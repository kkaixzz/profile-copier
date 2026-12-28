(function () {
    "use strict";

    // Profile Copier for Distra. Vendetta plugin format: Distra evaluates this file as one
    // expression with `vendetta` in scope, so the file has to start with "(".
    //
    // How it works: Discord draws profiles through a few helper functions. While the plugin runs,
    // those helpers get a stand-in for YOUR profile that has the copied parts on it. The real user
    // and profile objects are never changed, nothing is sent to Discord, and removing the patches
    // brings everything back. While an "edit profile" page is open the stand-in is switched off, so
    // copied text can never end up in a form that you save.

    var metro = vendetta.metro;
    var patcher = vendetta.patcher;
    var store = vendetta.plugin.storage;

    var BADGE_PREFIX = "profile-copier-";
    var MENU_COPY = "Copy profile (only you see it)";
    var MENU_RESET = "Reset to my profile";
    /** An edit page that started to draw but never appeared stops counting after this long. */
    var EDIT_GRACE_MS = 3000;

    // [key, title, on by default]
    var PARTS = [
        ["username", "Username", true],
        ["displayName", "Display name", true],
        ["avatar", "Profile picture", true],
        ["banner", "Banner", true],
        ["colors", "Profile colors", true],
        ["bio", "About me", false],
        ["pronouns", "Pronouns", false],
        ["decoration", "Avatar decoration", false],
        ["effect", "Profile effect and frame", false],
        ["nameplate", "Nameplate", false],
        ["tag", "Server tag", false],
        ["badges", "Badges", false]
    ].map(function (part) { return { key: part[0], title: part[1], on: part[2] }; });

    var unpatches = [];
    var active = false;
    /** The copied profile as plain data, or null when you look like yourself. */
    var look = null;
    /** What could not be set up, shown on the settings page. */
    var problems = [];
    /** Discord's profile object -> its stand-in, so an unchanged profile keeps the same stand-in. */
    var overlays = new WeakMap();
    /** Above zero while Discord builds text that can be sent. Names are real then. */
    var realNameDepth = 0;
    /** Edit pages that are open: token -> { shown, at }. */
    var editing = new Map();
    var avatarUtils = null;
    var userStore = null;
    var lastRequest = 0;

    /** This plugin's place in the shared list, see "One name, one tag". */
    var member = {
        title: "Profile Copier",
        order: 2,
        names: function () {
            var username = showing("username");
            var displayName = showing("displayName");
            return username || displayName ? {
                username: username ? look.username : "",
                discriminator: username ? look.discriminator : "",
                displayName: displayName ? look.globalName || look.username : ""
            } : null;
        },
        tag: function () { return active && store.showTag === true && messageRows !== null; },
        others: function () { return active && store.showTag === true && store.tagOthers === true; }
    };

    // ------------------------------------------------------------------
    // Small helpers

    function log(message, error) {
        try {
            vendetta.logger.warn("[Profile Copier] " + message, error === undefined ? "" : error);
        } catch (e) { /* logging must never break anything */ }
    }

    function toast(message) {
        try {
            vendetta.ui.toasts.showToast(message);
        } catch (e) { /* the settings page shows the result too */ }
    }

    function lookup(label, find) {
        try {
            var found = find();
            if (found != null) return found;
        } catch (e) {
            log("Lookup failed: " + label, e);
        }
        return null;
    }

    /** A Discord file's exports, by its source path, or by name when the path lookup is missing. */
    function findFile(path) {
        var name = path.slice(path.lastIndexOf("/") + 1).replace(/\.tsx?$/, "");
        return lookup(path, function () { return globalThis.distra.metro.findByFilePath(path); })
            || lookup(name, function () { return metro.findByName(name, false); });
    }

    function findStore(name) {
        return lookup(name, function () { return metro.findByStoreName(name); });
    }

    function currentUser() {
        try {
            if (!userStore) userStore = metro.findByStoreName("UserStore");
            return userStore ? userStore.getCurrentUser() || null : null;
        } catch (e) {
            return null; // not logged in yet
        }
    }

    function isMe(id) {
        if (id == null) return false;
        var me = currentUser();
        return !!me && me.id != null && String(me.id) === String(id);
    }

    /** Copies data only: no methods, no links to Discord's own objects. */
    function plain(value) {
        if (value == null || typeof value !== "object") return null;
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return null;
        }
    }

    function text(value) { return typeof value === "string" && value !== "" ? value : null; }

    // ------------------------------------------------------------------
    // Settings and the saved look

    function enabled(key) {
        var chosen = store.parts;
        var value = chosen && typeof chosen === "object" ? chosen[key] : undefined;
        if (typeof value === "boolean") return value;
        return PARTS.some(function (part) { return part.key === key && part.on; });
    }

    function setEnabled(key, value) {
        var next = {};
        PARTS.forEach(function (part) { next[part.key] = part.key === key ? value === true : enabled(part.key); });
        store.parts = next;
        overlays = new WeakMap();
    }

    /** True when the copied person has this part. Parts they don't have stay yours. */
    function has(key) {
        if (!look) return false;
        switch (key) {
            case "username": return !!look.username;
            case "displayName": return !!(look.globalName || look.username);
            case "avatar": return true; // without a picture, Discord's default one for them
            case "colors": return !!look.themeColors || look.accentColor != null;
            case "effect": return !!(look.profileEffect || look.profileFrame);
            case "badges": return look.badges.length > 0;
            default: return !!look[key];
        }
    }

    function isEditing() {
        var now = Date.now();
        var open = false;
        editing.forEach(function (page) {
            if (page.shown || now - page.at < EDIT_GRACE_MS) open = true;
        });
        return open;
    }

    /** Should this part of your profile be drawn as the copied one right now? */
    function showing(key) {
        return active && look !== null && enabled(key) && has(key) && !isEditing();
    }

    function saveLook(next) {
        look = next;
        overlays = new WeakMap();
        // Saved as text: storage hands out proxies for objects, and Discord should get plain data.
        store.saved = next ? JSON.stringify(next) : "";
        refresh();
    }

    function loadLook() {
        if (typeof store.saved !== "string" || !store.saved) return null;
        try {
            return snapshot(JSON.parse(store.saved), null);
        } catch (e) {
            log("The saved profile could not be read", e);
            return null;
        }
    }

    function colorPair(value) {
        return Array.isArray(value) && value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number"
            ? [value[0], value[1]] : null;
    }

    function badgeList(value) {
        if (!Array.isArray(value)) return [];
        return value.filter(function (badge) {
            return badge && badge.id != null && typeof badge.icon === "string";
        }).map(function (badge) {
            // Discord reacts to some real badge ids (Nitro pages, quests). It ignores ids it does not know.
            var id = String(badge.id);
            return {
                id: id.indexOf(BADGE_PREFIX) === 0 ? id : BADGE_PREFIX + id,
                description: text(badge.description) || "Badge",
                icon: badge.icon
            };
        });
    }

    function serverTag(value) {
        if (!value || !value.identityEnabled || !value.identityGuildId || !value.tag) return null;
        return { identityGuildId: String(value.identityGuildId), identityEnabled: true, tag: String(value.tag), badge: text(value.badge) };
    }

    /**
     * Everything there is to copy, as plain data. All parts are kept, so switching one on later works
     * without loading the profile again. Also used to check a saved look, which has the same fields.
     */
    function snapshot(user, profile) {
        if (!user || user.id == null) return null;
        var from = profile || user;
        return {
            id: String(user.id),
            username: text(user.username),
            globalName: text(user.globalName),
            discriminator: text(user.discriminator) || "0",
            avatar: text(user.avatar),
            banner: text(from.banner) || text(user.banner),
            themeColors: colorPair(from.themeColors),
            accentColor: typeof from.accentColor === "number" ? from.accentColor : null,
            bio: text(from.bio),
            pronouns: text(from.pronouns),
            decoration: plain(user.avatarDecoration || user.decoration),
            nameplate: plain(user.nameplate),
            tag: serverTag(user.primaryGuild || user.tag),
            badges: badgeList(from.badges),
            profileEffect: plain(from.profileEffect),
            profileFrame: plain(from.profileFrame)
        };
    }

    // ------------------------------------------------------------------
    // Copy and reset

    /** The other plugin that sets your names right now, if there is one. */
    function otherNames() {
        var owner = nameOwner();
        return owner && owner !== member ? owner.title : null;
    }

    /** Loads a profile the way Discord does when you open it. Reading only. */
    function loadProfile(id) {
        var actions = lookup("UserActionCreators", function () { return metro.findByProps("fetchProfile", "getUser"); });
        if (!actions) return Promise.reject(new Error("Discord's profile loader was not found"));
        return Promise.resolve(actions.fetchProfile(id, {})).catch(function (error) {
            // People you share no server with can have a closed profile. Name and pictures still work.
            log("The full profile could not be loaded", error);
            return actions.getUser(id);
        });
    }

    function readProfile(id) {
        var users = findStore("UserStore");
        var profiles = findStore("UserProfileStore");
        return {
            user: users ? users.getUser(id) || null : null,
            profile: profiles ? profiles.getUserProfile(id) || null : null
        };
    }

    /** Resolves to true when the profile was copied. Never rejects. */
    function copyProfile(id) {
        if (isMe(id)) {
            toast("That is your own profile");
            return Promise.resolve(false);
        }
        var request = ++lastRequest;
        function finish(loaded) {
            if (!active || request !== lastRequest) return false; // stopped, reset, or another copy started
            var next = snapshot(loaded.user, loaded.profile);
            if (!next) {
                toast("That user was not found");
                return false;
            }
            saveLook(next);
            var name = next.globalName || next.username || "That profile";
            var other = otherNames();
            toast(name + (loaded.profile ? " copied. Only you see it." : " copied, but only the public parts could be loaded.")
                + (other ? " " + other + " still sets your name." : ""));
            return true;
        }
        return Promise.resolve().then(function () {
            var loaded = readProfile(id);
            if (loaded.user && loaded.profile) return finish(loaded);
            return loadProfile(id).then(function () { return finish(readProfile(id)); });
        }).catch(function (error) {
            log("Could not copy", error);
            if (active && request === lastRequest) toast("That profile could not be loaded");
            return false;
        });
    }

    function resetProfile() {
        lastRequest += 1; // a copy that is still loading must not come back
        saveLook(null);
        var other = otherNames();
        toast("Your own profile is back" + (other ? ". " + other + " still sets your name." : ""));
    }

    // ------------------------------------------------------------------
    // Patches

    function canPatch(parent, method) {
        if (parent == null || typeof parent[method] !== "function") return false;
        var own = Object.getOwnPropertyDescriptor(parent, method);
        return !own || !!own.writable || !!own.set;
    }

    function patch(kind, parent, method, callback) {
        if (!canPatch(parent, method)) return false;
        try {
            unpatches.push(patcher[kind](method, parent, callback));
            return true;
        } catch (e) {
            log("Could not patch " + method, e);
            return false;
        }
    }

    function removePatches() {
        unpatchMessageRows();
        unpatches.splice(0).reverse().forEach(function (unpatch) {
            try {
                if (typeof unpatch === "function") unpatch();
            } catch (e) {
                log("Could not remove a patch", e);
            }
        });
    }

    /** A module's exports plus its default export, when that is an object with the same helpers. */
    function withDefault(found) {
        return found.default && found.default !== found && typeof found.default === "object" ? [found.default, found] : [found];
    }

    function replaceFirst(args, value) {
        var next = Array.prototype.slice.call(args);
        next[0] = value;
        return next;
    }

    /** The same object with some fields replaced. Everything else is read through from the real one. */
    function standIn(real, changes) {
        var fields = {};
        Object.keys(changes).forEach(function (key) {
            fields[key] = { value: changes[key], enumerable: true, configurable: true, writable: true };
        });
        return Object.create(real, fields);
    }

    // ------------------------------------------------------------------
    // One name, one tag
    //
    // Custom Username and Profile Copier share a list of who is running. Both follow the same rules,
    // so the order they load in does not matter:
    // - Names: Custom Username decides while a name is typed there. Otherwise Profile Copier does.
    // - "@username in chat": one plugin draws it, and on your messages it shows the username you see for yourself.
    // The idea and the format of the tag come from Cynosphere's Show Tag.

    var TEAM = Symbol.for("kkaixzz.distra.names");
    var messageRows = null;
    var undoTagPatch = null;
    /** Row message -> its name before any plugin added something to it. */
    var cleanNames = new WeakMap();
    /** What the tag has done since the plugin started, for the status on the settings page. */
    var seen = { rows: 0, own: 0, last: "", error: "" };

    function team() {
        return Array.isArray(globalThis[TEAM]) ? globalThis[TEAM] : [];
    }

    function joinTeam() {
        globalThis[TEAM] = team().filter(function (other) { return other.title !== member.title; })
            .concat(member).sort(function (a, b) { return a.order - b.order; });
    }

    function leaveTeam() {
        var rest = team().filter(function (other) { return other !== member; });
        if (rest.length) globalThis[TEAM] = rest;
        else delete globalThis[TEAM];
    }

    function firstInTeam(question) {
        return team().find(function (other) {
            try {
                return !!other[question]();
            } catch (e) {
                return false;
            }
        }) || null;
    }

    /** The plugin that decides your names right now, or null when they are real. */
    function nameOwner() { return firstInTeam("names"); }

    function drawsTag() { return active && firstInTeam("tag") === member; }

    function withTag(name, user, isReply, mine) {
        var username = user.username;
        var number = user.discriminator;
        if (mine) {
            var owner = nameOwner();
            var chosen = owner && owner.names();
            if (chosen && chosen.username) {
                username = chosen.username;
                number = chosen.discriminator || number;
            }
        }
        if (!username) return name;
        var plainName = isReply ? name.replace(/^@/, "") : name; // a reply that pings starts with @
        if (!number || number === "0") {
            // Your own name always gets the tag. Without it, two equal names look like a broken switch.
            return !mine && plainName.toLowerCase() === username.toLowerCase() ? name : name + " (@" + username + ")";
        }
        return name + (plainName === username ? "#" + number : " (" + username + "#" + number + ")");
    }

    /** True when Show Tag has already put the real username in this name. */
    function hasShowTag(name, user) {
        var full = user.username + "#" + user.discriminator;
        return name.replace(/^@/, "") === "\u200b" + user.username
            || [" (@" + user.username + ")", " (" + full + ")", full].some(function (end) { return name.slice(-end.length) === end; });
    }

    function tagMessage(message, user, isReply) {
        if (!message || typeof message.username !== "string" || !message.username || !user) return;
        if (user.bot && user.discriminator === "0000") return; // webhooks have no username
        var mine = isMe(user.id);
        if (!mine && !firstInTeam("others")) return;
        var name = message.username;
        var clean = cleanNames.get(message);
        if (clean !== undefined && clean !== name && hasShowTag(name, user)) name = clean;
        message.username = withTag(name, user, isReply, mine);
        if (mine) {
            seen.own += 1;
            seen.last = message.username;
        }
    }

    function repliedMessage(message) {
        return message && message.referencedMessage && message.referencedMessage.message || null;
    }

    function tagFailed(error) {
        seen.error = String(error && error.message || error);
        log("The tag could not be drawn", error);
    }

    function drawTag(args, result) {
        try {
            var row = args[0];
            var message = result && result.message;
            if (!drawsTag() || !message || !row || row.rowType !== 1 || !row.message) return undefined;
            tagMessage(message, row.message.author, false);
            var replied = repliedMessage(message);
            if (replied && currentUser()) tagMessage(replied, userStore.getUser(replied.authorId), true);
        } catch (e) {
            tagFailed(e);
        }
        return undefined;
    }

    /** A class of Discord's, by name or else by the file it is in. It must have `method`. */
    function findClass(name, path, method) {
        var found = null;
        [
            function () { return metro.findByName(name); },
            function () { return globalThis.distra.metro.findByFilePath(path); }
        ].some(function (find) {
            var file = lookup(name, find);
            found = [file, file && file.default, file && file[name]].find(function (one) {
                return typeof one === "function" && !!one.prototype && typeof one.prototype[method] === "function";
            }) || null;
            return found !== null;
        });
        return found;
    }

    function patchMessageRows() {
        var RowManager = findClass("RowManager", "modules/messages/native/renderer/RowGenerator.tsx", "generate");
        var rows = RowManager && RowManager.prototype;
        var done = patch("instead", rows, "generate", function (args, original) {
            var result = original.apply(this, args);
            var message = result && result.message;
            if (message && args[0] && args[0].rowType === 1) seen.rows += 1;
            if (!drawsTag()) return result;
            try {
                [message, repliedMessage(message)].forEach(function (one) {
                    if (one) cleanNames.set(one, one.username);
                });
                // Hooks that run after Discord's function run in the order they were added. Adding this one
                // again puts it last, so it also sees what Show Tag did, whichever was loaded first.
                if (undoTagPatch) undoTagPatch();
                undoTagPatch = patcher.after("generate", rows, drawTag);
            } catch (e) {
                tagFailed(e);
            }
            return result;
        });
        messageRows = done ? rows : null;
    }

    function unpatchMessageRows() {
        if (undoTagPatch) undoTagPatch();
        undoTagPatch = null;
        messageRows = null;
        chatsWatched = false;
        if (retryTimer !== null) clearTimeout(retryTimer);
        retryTimer = null;
    }

    /** Discord's chat code can be missing while the app is still starting. Looks once more, a bit later. */
    function retryIfMissing() {
        if (messageRows && chatsWatched) return;
        retryTimer = setTimeout(function () {
            retryTimer = null;
            if (active) redrawChats();
        }, RETRY_MS);
    }

    // Chats that are already open --------------------------------------
    //
    // Discord skips a message that did not change since it was last drawn, so a new name or tag would
    // only show on new messages. Each open chat has a manager that remembers what it drew. To redraw,
    // that memory is blanked and the chat is told there is a new list. The messages stay as they are,
    // and nothing is loaded or sent.

    var MAX_CHATS = 20;
    var chatsWatched = false;
    /** Goes up when names or tags changed. */
    var redrawVersion = 1;
    /** Chat manager -> the version it last drew. */
    var drawnVersion = new WeakMap();
    /** Chat managers that drew something while the plugin was on, so turning it off can clean them up. */
    var chats = [];
    var RETRY_MS = 3000;
    var retryTimer = null;

    function forgetDrawn(chat) {
        var old = chat._messages;
        if (!old || Array.isArray(old) || !old._map) return; // nothing drawn yet
        var blank = {};
        Object.keys(old._map).forEach(function (id) {
            var message = old._map[id];
            if (message) blank[id] = { id: message.id, blocked: message.blocked, ignored: message.ignored };
        });
        chat._messages = Object.create(old, { _map: { value: blank, enumerable: true, configurable: true, writable: true } });
    }

    function watchChats() {
        var ChatManager = findClass("ChatManager", "modules/messages/native/renderer/ChatManager.tsx", "setup");
        // Discord calls setup right before it compares the messages with what it drew last time.
        chatsWatched = patch("before", ChatManager && ChatManager.prototype, "setup", function () {
            if (drawnVersion.get(this) === redrawVersion) return undefined;
            drawnVersion.set(this, redrawVersion);
            if (chats.indexOf(this) === -1) chats.push(this);
            if (chats.length > MAX_CHATS) chats.shift();
            forgetDrawn(this);
            return undefined;
        });
    }

    /** Draws the names in chats that are open again. Local only. */
    function redrawChats() {
        redrawVersion += 1;
        if (active) {
            if (!messageRows) patchMessageRows();
            if (!chatsWatched) watchChats();
        } else {
            chats.splice(0).forEach(forgetDrawn);
        }
        try {
            var file = lookup("ChannelMessages", function () { return globalThis.distra.metro.findByFilePath("lib/ChannelMessages.tsx"); })
                || lookup("ChannelMessages", function () { return metro.findByProps("getOrCreate", "commit", "hasPresent"); });
            var loaded = [file && file.default, file].find(function (one) {
                return !!one && typeof one.forEach === "function" && typeof one.commit === "function";
            });
            var messageStore = metro.findByStoreName("MessageStore");
            if (!loaded || !messageStore) return;
            var lists = [];
            loaded.forEach(function (list) { lists.push(list); });
            lists.forEach(function (list) {
                if (!list || !list.ready || typeof list.mutate !== "function") return;
                var copy = list.mutate({}); // the same messages in a new list
                if (copy && copy !== list && copy.channelId === list.channelId && copy.length === list.length) loaded.commit(copy);
            });
            messageStore.emitChange();
        } catch (e) {
            log("Open chats could not be redrawn", e);
        }
    }

    function tagStatus() {
        if (!messageRows) return "Not working: Discord's message list was not found";
        if (seen.error) return "Error: " + seen.error;
        var drawer = firstInTeam("tag");
        if (drawer && drawer !== member) return "Drawn by " + drawer.title + ". See the status there.";
        if (!drawer) return "Off. Discord's message list was found.";
        if (!currentUser()) return "On, but Discord has not loaded your account yet";
        var later = chatsWatched ? "" : " Reopen a chat to see a change in it.";
        if (!seen.rows) return "On, but Discord has not drawn a message yet. Open a chat and check again." + later;
        if (!seen.own) return "On. " + seen.rows + " messages drawn, but none of yours yet." + later;
        return "Working. Last one: " + seen.last + later;
    }

    function checkTag() {
        seen.error = "";
        refresh();
    }

    // Names ------------------------------------------------------------

    function renamed(user) {
        if (realNameDepth > 0 || !look || !user || typeof user !== "object" || !isMe(user.id)) return user;
        var names = member.names();
        if (!names || nameOwner() !== member) return user;
        var changes = {};
        if (names.username) {
            changes.username = names.username;
            changes.discriminator = names.discriminator;
        }
        if (names.displayName) {
            changes.globalName = names.displayName;
            changes.global_name = names.displayName;
        }
        return standIn(user, changes);
    }

    function patchName(parent, method) {
        return patch("before", parent, method, function (args) {
            // "identifiable: always" is asked for when the tag is copied or sent. It stays real.
            if (method === "getUserTag" && args[1] && args[1].identifiable === "always") return undefined;
            var shown = renamed(args[0]);
            return shown === args[0] ? undefined : replaceFirst(args, shown);
        });
    }

    /** Runs `method` with real names. `only` can limit this to some calls. */
    function guard(parent, method, only) {
        return patch("instead", parent, method, function (args, original) {
            if (only && !only(args)) return original.apply(this, args);
            realNameDepth += 1;
            try {
                return original.apply(this, args);
            } finally {
                realNameDepth -= 1;
            }
        });
    }

    function patchNames() {
        var names = lookup("UserUtils", function () { return metro.findByProps("nameFromUser", "getUserTag"); });
        if (!names) {
            problems.push("Discord's name functions were not found, so names are not copied.");
            return;
        }
        // Discord writes "@username" into the message box and matches it with the real username when you
        // send. Create Server fills in "<your name>'s server". Without a guard, those names stay real.
        var complete = lookup("AutocompleteUtils", function () { return metro.findByProps("getAutocompleteResultText", "getMentionTextWithUser"); });
        var parser = lookup("MessageParser", function () { return metro.findByProps("unparseWithMeta", "parsePreprocessor"); });
        function editable(args) { return !args[2]; } // third argument: text for a notification, never sent
        var mentionsSafe = [
            guard(complete, "getAutocompleteResultText"),
            guard(complete, "getMentionTextWithUser"),
            guard(parser, "unparse", editable),
            guard(parser, "unparseWithMeta", editable)
        ].every(Boolean);
        var servers = findFile("utils/GuildUtils.tsx");
        var serverNameSafe = !!servers && withDefault(servers).map(function (target) {
            return guard(target, "getGuildNameSuggestion");
        }).some(Boolean);

        var patched = 0;
        withDefault(names).forEach(function (target) {
            var methods = ["useName", "getFormattedName", "getGlobalName", "useUserTag"];
            if (serverNameSafe) methods.push("getName");
            if (mentionsSafe) methods.push("getUserTag");
            methods.forEach(function (method) { if (patchName(target, method)) patched += 1; });
        });
        if (!patched) problems.push("Discord's name functions could not be changed, so names are not copied.");
        else if (!mentionsSafe || !serverNameSafe) problems.push("A safeguard for sent text could not be set up, so some places keep your real name.");
    }

    // Pictures ---------------------------------------------------------

    /** What the picture address is built from. It is used for the address only. */
    function pictureOwner(user) {
        return standIn(user || {}, { id: look.id, avatar: look.avatar, discriminator: look.discriminator, bot: false, isProvisional: false });
    }

    function patchAvatars() {
        var found = lookup("AvatarUtils", function () { return metro.findByProps("getUserAvatarURL", "getUserBannerURL"); });
        if (!found) {
            problems.push("Discord's picture functions were not found, so the profile picture and banner are not copied.");
            return;
        }
        avatarUtils = found;
        var file = findFile("utils/AvatarUtils.tsx") || found;
        var targets = withDefault(file);
        if (targets.indexOf(found) === -1) targets.push(found);

        var patched = 0;
        targets.forEach(function (target) {
            ["getUserAvatarURL", "getUserAvatarSource"].forEach(function (method) {
                if (patch("before", target, method, function (args) {
                    var user = args[0];
                    if (!user || !isMe(user.id) || !showing("avatar")) return undefined;
                    return replaceFirst(args, pictureOwner(user));
                })) patched += 1;
            });
            // Your picture for one server would hide the copied one.
            patch("instead", target, "getGuildMemberAvatarURLSimple", function (args, original) {
                var wanted = args[0];
                if (!wanted || !isMe(wanted.userId) || !showing("avatar")) return original.apply(this, args);
                return avatarUtils.getUserAvatarURL(pictureOwner(null), wanted.canAnimate, wanted.size, null, wanted.canWebP);
            });
        });
        if (!patched) problems.push("Discord's picture functions could not be changed, so the profile picture is not copied.");
    }

    // The profile page -------------------------------------------------

    /** Your profile with the copied parts on it. */
    function profileStandIn(real) {
        var known = overlays.get(real);
        if (known) return known;
        var copied = look;
        var changes = {};
        function on(key) { return enabled(key) && has(key); }

        if (on("banner") && avatarUtils) {
            changes.banner = copied.banner;
            changes.isUsingGuildMemberBanner = function () { return false; };
            changes.getBannerURL = function (options) {
                var o = options || {};
                return avatarUtils.getUserBannerURL({ id: copied.id, banner: copied.banner, canAnimate: o.canAnimate, size: o.size });
            };
            changes.getPreviewBanner = function (pending, canAnimate, size) {
                if (pending !== undefined) return real.getPreviewBanner(pending, canAnimate, size);
                return changes.getBannerURL({ canAnimate: canAnimate, size: size === undefined ? 480 : size });
            };
        }
        if (on("colors")) {
            if (copied.accentColor != null) changes.accentColor = copied.accentColor;
            changes.themeColors = copied.themeColors;
            changes.getPreviewThemeColors = function (pending) {
                return pending !== undefined ? real.getPreviewThemeColors(pending) : copied.themeColors;
            };
            if (copied.themeColors) {
                // Discord only draws two-color themes for profiles that have Nitro. Display only.
                changes.canEditThemes = true;
                changes.canUsePremiumProfileCustomization = true;
            }
        }
        if (on("bio")) {
            changes.bio = copied.bio;
            changes.isUsingGuildMemberBio = function () { return false; };
            changes.getPreviewBio = function (pending) { return pending !== undefined ? real.getPreviewBio(pending) : copied.bio; };
        }
        if (on("pronouns")) {
            changes.pronouns = copied.pronouns;
            changes.isUsingGuildMemberPronouns = function () { return false; };
            changes.getPreviewPronouns = function (pending) { return pending !== undefined ? real.getPreviewPronouns(pending) : copied.pronouns; };
        }
        if (on("effect")) {
            if (copied.profileEffect) changes.profileEffect = copied.profileEffect;
            if (copied.profileFrame) changes.profileFrame = copied.profileFrame;
        }
        if (on("badges")) changes.getBadges = function () { return copied.badges.slice(); };

        var shown = Object.keys(changes).length ? standIn(real, changes) : real;
        overlays.set(real, shown);
        return shown;
    }

    function patchProfile() {
        var file = findFile("modules/user_profile/hooks/useDisplayProfile.tsx");
        var patched = 0;
        ["default", "useDisplayProfileWithFetchEffect", "getDisplayProfile"].forEach(function (method) {
            if (patch("after", file, method, function (args, profile) {
                if (!active || !look || !profile || typeof profile !== "object" || !isMe(args[0]) || isEditing()) return undefined;
                return profileStandIn(profile);
            })) patched += 1;
        });
        if (!patched) problems.push("Discord's profile page data was not found, so the banner, colors and other profile parts are not copied.");

        // The block with the names, server tag and badges. Your own profile gets its badges from a second list.
        var info = findFile("modules/user_profile/native/UserProfilePrimaryInfo.tsx");
        patch("before", info, "default", function (args) {
            var props = args[0];
            if (!props || !props.user || !isMe(props.user.id)) return undefined;
            var changes = {};
            if (showing("tag") && props.primaryGuildOverride === undefined) changes.primaryGuildOverride = look.tag;
            if (showing("badges")) {
                changes.catalogBadges = null;
                var ready = Array.isArray(props.badges) && props.badges.some(function (badge) {
                    return badge && String(badge.id).indexOf(BADGE_PREFIX) === 0;
                });
                if (!ready) changes.badges = look.badges.slice();
            }
            return Object.keys(changes).length ? replaceFirst(args, Object.assign({}, props, changes)) : undefined;
        });
    }

    function patchCollectibles() {
        var decorations = findFile("modules/collectibles/avatar_decorations/useAvatarDecoration.tsx");
        ["useAvatarDecoration", "getAvatarDecoration"].forEach(function (method) {
            patch("after", decorations, method, function (args) {
                return args[0] && isMe(args[0].id) && showing("decoration") ? look.decoration : undefined;
            });
        });
        var nameplates = findFile("modules/collectibles/nameplates/hooks/useNameplate.tsx");
        patch("after", nameplates, "useNameplate", function (args) {
            var user = args[0] && args[0].user;
            return user && isMe(user.id) && showing("nameplate") ? look.nameplate : undefined;
        });
    }

    // Edit pages -------------------------------------------------------

    /** Wraps an edit page. As long as it is open, everything shows your real profile. */
    function EditGuard(props) {
        var React = metro.common.React;
        var token = React.useRef(null);
        if (!token.current) {
            token.current = {};
            editing.set(token.current, { shown: false, at: Date.now() });
        }
        React.useEffect(function () {
            var key = token.current;
            editing.set(key, { shown: true, at: Date.now() });
            return function () {
                editing.delete(key);
                if (active && look) refresh();
            };
        }, []);
        return props.children;
    }

    /** False when an edit page can't be guarded. The copied text parts are then not shown at all. */
    function patchEditPages() {
        return ["UserProfileEditForm", "GuildProfileEditForm"].map(function (name) {
            var file = findFile("modules/user_profile/native/" + name + ".tsx");
            return patch("after", file, "default", function (args, page) {
                return page ? metro.common.React.createElement(EditGuard, null, page) : undefined;
            });
        }).every(Boolean);
    }

    // The menu on a profile --------------------------------------------

    /** The element that holds the menu's groups of items. */
    function findMenu(node, depth) {
        if (!node || typeof node !== "object" || depth > 12) return null;
        if (Array.isArray(node)) {
            for (var i = 0; i < node.length; i++) {
                var inside = findMenu(node[i], depth + 1);
                if (inside) return inside;
            }
            return null;
        }
        var props = node.props;
        if (!props) return null;
        if (Array.isArray(props.items) && Array.isArray(props.items[0])) return node;
        return findMenu(props.children, depth + 1);
    }

    function patchMenu() {
        var file = findFile("modules/user_profile/native/UserProfileOverflowMenu.tsx");
        var done = patch("after", file, "default", function (args, element) {
            var user = args[0] && args[0].user;
            if (!active || !user || user.id == null) return undefined;
            var menu = findMenu(element, 0);
            if (!menu) return undefined;
            var mine = isMe(user.id);
            if (mine && !look) return undefined;
            var label = mine ? MENU_RESET : MENU_COPY;
            var items = menu.props.items[0];
            if (items.some(function (item) { return item && item.label === label; })) return undefined;
            var id = String(user.id);
            items.push({ label: label, action: mine ? resetProfile : function () { copyProfile(id); } });
            return undefined;
        });
        if (!done) problems.push("The menu on profiles was not found. Use a user ID on this page instead.");
    }

    // ------------------------------------------------------------------

    function applyPatches() {
        if (!findStore("UserStore")) {
            problems.push("Discord's account data was not found, so the plugin can't tell which profile is yours. Nothing is changed.");
            return;
        }
        patchNames();
        patchMessageRows();
        watchChats();
        patchAvatars();
        // No guard on the edit pages: leave the profile page alone, so copied text can't be saved by accident.
        if (patchEditPages()) patchProfile();
        else problems.push("Discord's edit profile pages were not found. The banner, colors and other profile parts are not shown, to keep copied text out of your real profile.");
        patchCollectibles();
        patchMenu();
    }

    /** Asks the screens that are open to read your profile again. Local only. */
    function refresh() {
        if (!currentUser()) return;
        ["UserStore", "GuildMemberStore", "UserProfileStore"].forEach(function (name) {
            var found = findStore(name);
            try {
                if (found && typeof found.emitChange === "function") found.emitChange();
            } catch (e) {
                log("Could not refresh " + name, e);
            }
        });
        redrawChats();
    }

    function start() {
        active = false;
        removePatches();
        problems = [];
        overlays = new WeakMap();
        editing.clear();
        realNameDepth = 0;
        seen = { rows: 0, own: 0, last: "", error: "" };
        avatarUtils = null;
        userStore = null;
        look = loadLook();
        applyPatches();
        active = true;
        joinTeam();
        retryIfMissing();
        problems.forEach(function (problem) { log(problem); });
        if (look || member.tag()) refresh();
    }

    function onUnload() {
        active = false;
        leaveTeam();
        lastRequest += 1;
        removePatches();
        refresh();
        look = null; // stays in storage, so turning the plugin on again brings it back
        overlays = new WeakMap();
        editing.clear();
        avatarUtils = null;
        userStore = null;
    }

    // ------------------------------------------------------------------
    // Settings page

    function reloadDiscord() {
        try {
            globalThis.distra.reload();
        } catch (e) {
            toast("Close and reopen Discord instead");
        }
    }

    function h() {
        var React = metro.common.React;
        return React.createElement.apply(React, arguments);
    }

    function palette() {
        var light = false;
        try {
            light = metro.findByStoreName("ThemeStore").theme === "light";
        } catch (e) { /* dark is the default */ }
        return light
            ? { light: true, field: "#ffffff", border: "#d4d6da", text: "#1e1f22", faint: "#6d6f78" }
            : { light: false, field: "#0b0b0c", border: "#232428", text: "#f2f3f5", faint: "#80848e" };
    }

    function Settings() {
        var React = metro.common.React;
        var RN = metro.common.ReactNative;
        var input = React.useState("");
        var busy = React.useState(false);
        var redraw = React.useReducer(function (n) { return n + 1; }, 0)[1];
        var colors = palette();
        var ui = lookup("settings components", function () { return metro.findByProps("TableRow", "TableRowGroup", "Stack"); });
        var switches = lookup("switch row", function () { return metro.findByProps("TableSwitchRow"); });

        function title(key, value) {
            return h(RN.Text, { key: key, style: { color: colors.text, fontSize: 16, fontWeight: "600" } }, value);
        }
        function hint(key, value) {
            return h(RN.Text, { key: key, style: { color: colors.faint, fontSize: 13, lineHeight: 18 } }, value);
        }
        function row(key, label, subLabel, onPress) {
            if (ui) return h(ui.TableRow, { key: key, label: label, subLabel: subLabel || undefined, onPress: onPress });
            return h(RN.TouchableOpacity, { key: key, onPress: onPress, style: { paddingVertical: 12 } }, title("label", label), subLabel ? hint("hint", subLabel) : null);
        }
        function group(key, label, rows) {
            if (ui) return h.apply(null, [ui.TableRowGroup, { key: key, title: label }].concat(rows));
            return h.apply(null, [RN.View, { key: key }, label ? title("title", label) : null].concat(rows));
        }
        function toggle(key, label, subLabel, value, onChange) {
            var Switch = switches && switches.TableSwitchRow;
            if (ui && Switch) return h(Switch, { key: key, label: label, subLabel: subLabel || undefined, value: value, onValueChange: onChange });
            return row(key, label + ": " + (value ? "On" : "Off"), subLabel, function () { onChange(!value); });
        }

        function onCopy() {
            if (busy[0]) return;
            var match = /^(?:<@!?)?(\d{15,21})>?$/.exec(String(input[0]).trim());
            if (!match) {
                toast("Enter a user ID: 15 to 21 digits");
                return;
            }
            busy[1](true);
            copyProfile(match[1]).then(function (copied) {
                busy[1](false);
                if (copied) input[1]("");
                redraw();
            });
        }
        function onReset() {
            resetProfile();
            redraw();
        }
        function onRetry() {
            start();
            redraw();
            toast(problems.length ? "Some parts still do not work" : "Working again");
        }

        var name = look ? look.globalName || look.username || look.id : "";
        var other = otherNames();
        var status = problems.map(function (problem, at) { return row("p" + at, "Problem", problem); });
        if (problems.length) status.push(row("retry", "Try again", "Looks for Discord's functions again", onRetry));

        return h(RN.ScrollView, { style: { flex: 1 }, contentContainerStyle: { padding: 16, paddingBottom: 64, gap: 24 }, keyboardShouldPersistTaps: "handled" },
            status.length ? group("status", "Not working", status) : null,
            hint("intro", "Open someone's profile, tap the three dots and choose \"" + MENU_COPY + "\". Only you see the copied look, on this device. Your real profile is never changed."),
            group("now", "Now", [
                row("look", look ? "You look like " + name : "You look like yourself", look && look.username ? "@" + look.username : undefined),
                other ? row("names", "Your name comes from " + other, "Clear the names there to use copied ones") : null,
                row("reset", MENU_RESET, look ? "Removes the copied look everywhere" : "Nothing is copied", onReset),
                row("reload", "Reload Discord", "If a screen still shows the old look", reloadDiscord)
            ].filter(Boolean)),
            h(RN.View, { key: "id", style: { gap: 8 } },
                title("label", "Copy with a user ID"),
                h(RN.TextInput, {
                    key: "input",
                    value: input[0],
                    onChangeText: input[1],
                    placeholder: "User ID",
                    placeholderTextColor: colors.faint,
                    keyboardType: "number-pad",
                    keyboardAppearance: colors.light ? "light" : "dark",
                    autoCorrect: false,
                    maxLength: 26,
                    style: { color: colors.text, backgroundColor: colors.field, borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 16 }
                }),
                hint("help", "To get an ID, turn on Developer Mode in Discord's Advanced settings, then copy it from the person's profile menu."),
                row("copy", busy[0] ? "Loading..." : "Copy this profile", undefined, onCopy)
            ),
            group("parts", "What to copy", PARTS.map(function (part) {
                var missing = look && !has(part.key) ? "They don't have this, so yours stays" : null;
                return toggle(part.key, part.title, missing, enabled(part.key), function (value) {
                    setEnabled(part.key, value);
                    refresh();
                    redraw();
                });
            })),
            group("chat", "In chat", [
                toggle("showTag", "Show @username", "Adds it after your name above your messages, only for you", store.showTag === true, function (value) {
                    store.showTag = value;
                    refresh();
                    redraw();
                }),
                toggle("tagOthers", "On other people's messages too", "Shows their real username", store.tagOthers === true, function (value) {
                    store.tagOthers = value;
                    refresh();
                    redraw();
                }),
                row("tagStatus", "@username status", tagStatus() + "\nTap to check again.", function () {
                    checkTag();
                    redraw();
                })
            ]),
            hint("rules", "If you also use Custom Username: the names you type there always win. Copied names show only while both fields there are empty. "
                + "Your messages get one tag, even if the switch is on in both plugins. On your messages it also replaces the tag from Cynosphere's Show Tag."),
            hint("note", "Close and reopen your profile to see a change. While you edit your profile, you always see the real one.")
        );
    }

    return { onLoad: start, onUnload: onUnload, settings: Settings };
})()
