// @username in chat, and how Custom Username, Profile Copier and Show Tag get along.
// Run with: node --test tests/chat.test.mjs
// This file is the same in both repositories. Put distra-custom-username and profile-copier next to
// each other to run every test. With only one of them, the tests that need both are skipped.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

const find = repo => [`../../${repo}/index.js`, "../index.js"].map(path => new URL(path, import.meta.url)).filter(existsSync).map(url => readFileSync(url, "utf8"));
const CODE = {
    custom: find("distra-custom-username").find(code => code.includes("// Custom Username for Distra")),
    copier: find("profile-copier").find(code => code.includes("// Profile Copier for Distra")),
};
const both = { skip: CODE.custom && CODE.copier ? false : "needs both repositories" };
const ME = "100000000000000001";
const FRIEND = "200000000000000002";

/** Same order as spitroast, which Distra uses: before, instead, then after, each in the order added. */
function createPatcher() {
    const patches = new Map();
    const add = kind => (method, parent, callback) => {
        let patch = patches.get(parent[method]);
        if (!patch) {
            const original = parent[method];
            patch = { before: new Map(), instead: new Map(), after: new Map() };
            const own = patch;
            const patched = function (...args) {
                for (const hook of own.before.values()) args = hook.call(this, args) ?? args;
                let result = [...own.instead.values()].reduce((previous, hook) => (...next) => hook.call(this, next, previous), (...next) => original.apply(this, next))(...args);
                for (const hook of own.after.values()) result = hook.call(this, args, result) ?? result;
                return result;
            };
            patch.restore = () => { patches.delete(patched); parent[method] = original; };
            patches.set(patched, patch);
            parent[method] = patched;
        }
        const id = Symbol();
        patch[kind].set(id, callback);
        return () => {
            if (patch[kind].delete(id) && !patch.before.size && !patch.instead.size && !patch.after.size) patch.restore();
        };
    };
    return { patches, before: add("before"), instead: add("instead"), after: add("after") };
}

/** Show Tag by Cynosphere (Unlicense), with the types taken out. */
function showTag(vendetta) {
    const { after } = vendetta.patcher;
    const RowManager = vendetta.metro.findByName("RowManager");
    const UserStore = vendetta.metro.findByStoreName("UserStore");
    const storage = vendetta.plugin.storage;
    let unpatch;
    return {
        onLoad() {
            unpatch = after("generate", RowManager.prototype, ([row], { message }) => {
                if (row.rowType !== 1) return;
                if (message.username == null) return;
                const user = row.message.author;
                if (!user) return;
                if (user.bot && user.discriminator == "0000") return;
                if (storage.onlyUsername) {
                    message.username = "\u200b" + user.username;
                    if (message.referencedMessage?.message?.username) {
                        const replyMessage = message.referencedMessage.message;
                        const replyUser = UserStore.getUser(replyMessage.authorId);
                        if (!replyUser) return;
                        if (replyUser.bot && replyUser.discriminator == "0000") return;
                        const mentions = replyMessage.username.startsWith("@");
                        replyMessage.username = "\u200b" + replyUser.username;
                        if (mentions) replyMessage.username = "@" + replyMessage.username;
                    }
                    return;
                }
                if (user.discriminator == "0") {
                    if (row.message.nick && row.message.nick.toLowerCase() != user.username) message.username = `${row.message.nick} (@${user.username})`;
                    else if (message.username.toLowerCase() != user.username) message.username += " (@" + user.username + ")";
                } else if (row.message.nick && row.message.nick != user.username) message.username = `${row.message.nick} (${user.username}#${user.discriminator})`;
                else if (message.username != user.username) message.username += ` (${user.username}#${user.discriminator})`;
                else message.username += "#" + user.discriminator;
                if (message.referencedMessage?.message?.username) {
                    const replyMessage = message.referencedMessage.message;
                    const replyUser = UserStore.getUser(replyMessage.authorId);
                    const oldUsername = replyMessage.username.replace("@", "");
                    if (!replyUser) return;
                    if (replyUser.bot && replyUser.discriminator == "0000") return;
                    if (replyUser.discriminator == "0") {
                        if (oldUsername.toLowerCase() != replyUser.username) replyMessage.username += " (@" + replyUser.username + ")";
                    } else if (oldUsername != replyUser.username) replyMessage.username += " (" + replyUser.tag + ")";
                    else replyMessage.username += "#" + replyUser.discriminator;
                }
            });
        },
        onUnload() { unpatch?.(); },
    };
}

const NOOP = 0, INSERT = 1, UPDATE = 2;

/**
 * Discord's chat, as far as the tag depends on it. The names of the fields and the rules for drawing were
 * checked against Discord's own mobile code (createMessageContent, RowGenerator, ChatManager, ChannelMessages):
 * - The name is in `username`. The server tag is in fields of its own (`clanTag` and others).
 * - A nickname for one server replaces the name.
 * - A chat only looks at its messages again when it gets a new list, and only draws the ones that changed.
 */
function createChat(users, nameOf) {
    const row = (message, inReply) => ({
        id: message.id, channelId: message.channel_id, guildId: message.guild_id, type: message.reply ? 19 : 0, flags: 0, state: "SENT", reactions: [], mentioned: false,
        tagText: message.author.bot ? "APP" : undefined, opTagText: undefined,
        username: (inReply && message.ping ? "@" : "") + (message.serverNick ?? nameOf(message.author)),
        avatarURL: `avatars/${message.author.id}`, avatarDecorationURL: null, authorId: message.author.id,
        usernameColor: 7, roleColor: 7, roleColors: null, shouldShowRoleDot: false, shouldShowRoleOnName: true, colorString: 7, roleIcon: undefined,
        timestamp: "9:06 PM", content: [{ type: "text", content: message.content }], isEditing: false, renderContentOnly: false,
        clanTagGuildId: message.author.primaryGuild?.identityGuildId, clanTag: message.author.primaryGuild?.tag, clanBadgeUrl: message.author.primaryGuild && "badge",
        isFirst: true, isAnnouncementChannel: false, displayNameStyles: null, isCurrentUserMessageAuthor: message.author.id === ME,
        referencedMessage: !inReply && message.reply ? { state: 0, message: row(message.reply, true) } : undefined,
    });
    class RowManager {
        generate(data) { return data.rowType === 1 ? { type: 1, changeType: data.changeType, message: row(data.message, false) } : { type: data.rowType, text: "divider" }; }
    }
    class ChatManager {
        _messages = null;
        setup(messages) { this.messages = messages; }
        determineChangeType({ message }) {
            if (this._messages == null) return INSERT;
            const old = this._messages._map[message.id];
            return old == null ? INSERT : isDeepStrictEqual(old, message) ? NOOP : UPDATE;
        }
        finish() { this._messages = this.messages; }
    }
    class ChannelMessages {
        static lists = new Map();
        static forEach(callback) { this.lists.forEach(callback); }
        static commit(list) { this.lists.set(list.channelId, list); }
        ready = true;
        constructor(channelId, messages) {
            this.channelId = channelId;
            this._array = messages;
            this._map = Object.fromEntries(messages.map(message => [message.id, message]));
        }
        get length() { return this._array.length; }
        mutate(changes) { return Object.assign(new ChannelMessages(this.channelId, this._array), changes); }
    }
    const open = new Set();
    let nextId = 1;
    const MessageStore = { emits: 0, emitChange() { this.emits += 1; open.forEach(update => update()); } };
    /** Sends a message in a channel. `guild` null is a DM. */
    const say = (channel, author, content, { guild = "77", ...more } = {}) => {
        const message = Object.freeze({ id: String(nextId++), channel_id: channel, guild_id: guild, author: users[author], content, ...more });
        ChannelMessages.commit(new ChannelMessages(channel, [...ChannelMessages.lists.get(channel)?._array ?? [], message]));
        MessageStore.emitChange();
        return message;
    };
    /** Opens a chat and gives back a function that reads what is on screen. */
    const openChat = channel => {
        const manager = new ChatManager();
        const rows = new RowManager();
        const drawn = new Map();
        let list = null;
        let draws = 0;
        const update = () => {
            const next = ChannelMessages.lists.get(channel);
            if (!next || next === list) return;
            list = next;
            manager.setup(next);
            for (const message of next._array) {
                const made = rows.generate({ rowType: 1, message, changeType: manager.determineChangeType({ message }) });
                if (made.changeType === NOOP) continue;
                drawn.set(message.id, made.message);
                draws += 1;
            }
            manager.finish();
        };
        open.add(update);
        update();
        const read = () => [...drawn.values()];
        return { rows: read, names: () => read().map(message => message.username), draws: () => draws };
    };
    return { RowManager, ChatManager, ChannelMessages, MessageStore, say, openChat };
}

function world({ noRows = false, byPath = false, nick, me = {} } = {}) {
    delete globalThis[Symbol.for("kkaixzz.distra.names")];
    const users = Object.fromEntries([
        { id: ME, username: "realme", globalName: "Real Me", discriminator: "0", ...me },
        { id: FRIEND, username: "friend", globalName: "Best Friend", discriminator: "0" },
        { id: "3", username: "same", globalName: "Same", discriminator: "0" },
        { id: "4", username: "Robot", globalName: null, discriminator: "1234", bot: true, tag: "Robot#1234" },
        { id: "5", username: "Hook", globalName: null, discriminator: "0000", bot: true, tag: "Hook#0000" },
    ].map(user => [user.id, Object.freeze(user)]));
    const store = extra => ({ emits: 0, emitChange() { this.emits += 1; }, ...extra });
    const getName = user => user.globalName || user.username;
    const helpers = { getName, useName: getName, getFormattedName: getName, getGlobalName: user => user.globalName, useUserTag: user => user.username, getUserTag: user => user.username };
    const names = { ...helpers, nameFromUser: getName, default: { ...helpers } };
    const chat = createChat(users, user => names.default.getName(user));
    const { RowManager, ChatManager, ChannelMessages } = chat;
    const stores = {
        UserStore: store({ getCurrentUser: () => users[ME], getUser: id => users[id] }),
        GuildMemberStore: store(), UserProfileStore: store({ getUserProfile: () => undefined }), ThemeStore: { theme: "dark" }, MessageStore: chat.MessageStore,
    };
    const originals = [RowManager.prototype.generate, ChatManager.prototype.setup];
    const suggestion = () => names.default.getName(users[ME]);
    const guilds = { getGuildNameSuggestion: suggestion, default: { getGuildNameSuggestion: suggestion } };
    const modules = [
        names, { getAutocompleteResultText() { }, getMentionTextWithUser: () => names.default.getUserTag(users[ME]) }, { unparse() { }, unparseWithMeta() { }, parsePreprocessor() { } },
        { TableRow: "TableRow", TableRowGroup: "Group", Stack: "Stack", TableSwitchRow: "Switch" },
    ];
    /** What Discord has loaded. Tests can change it to act like an app that is still starting. */
    const loaded = { rows: !noRows };
    const native = "modules/messages/native/renderer/";
    const files = { "utils/GuildUtils.tsx": () => guilds, "lib/ChannelMessages.tsx": () => ({ default: ChannelMessages }) };
    files[`${native}RowGenerator.tsx`] = () => byPath && loaded.rows ? { default: RowManager } : undefined;
    files[`${native}ChatManager.tsx`] = () => loaded.rows ? { default: ChatManager, MockChatManager: {} } : undefined;
    globalThis.distra = { reload() { }, metro: { findByFilePath: path => files[path]?.() } };
    const React = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        useState: value => [value, () => { }], useReducer: () => [0, () => { }],
    };
    const patcher = createPatcher();
    const toasts = [];
    const load = (code, storage) => {
        const vendetta = {
            patcher, plugin: { storage }, logger: { warn() { } }, ui: { toasts: { showToast: text => toasts.push(text) } },
            metro: {
                common: { React, ReactNative: { View: "View", Text: "Text", ScrollView: "ScrollView", TextInput: "TextInput" }, clipboard: {} },
                findByProps: (...props) => modules.find(module => props.every(prop => module[prop] != null)),
                findByStoreName: name => stores[name], findByName: name => name === "RowManager" && loaded.rows && !byPath ? RowManager : undefined,
            },
        };
        const plugin = typeof code === "function" ? code(vendetta) : new Function("vendetta", `return ${code}`)(vendetta);
        const nodes = () => { const out = []; (function walk(node) { if (Array.isArray(node)) node.forEach(walk); else if (node?.props) { out.push(node); walk(node.props.children); } })(plugin.settings()); return out; };
        const row = label => nodes().find(node => node.props.label === label);
        return {
            plugin, storage, nodes, row, on: () => plugin.onLoad(), off: () => plugin.onUnload(),
            flip: value => row("Show @username").props.onValueChange(value), flipOthers: value => row("On other people's messages too").props.onValueChange(value),
            status: () => row("@username status")?.props.subLabel.split("\n")[0], check: () => row("@username status").props.onPress(),
        };
    };
    const header = (id = ME, more = {}) => {
        const { message } = new RowManager().generate({ rowType: 1, message: { author: users[id], nick, ...more } });
        return message.referencedMessage ? [message.username, message.referencedMessage.message.username] : message.username;
    };
    const clean = () => RowManager.prototype.generate === originals[0] && ChatManager.prototype.setup === originals[1] && patcher.patches.size === 0;
    return { users, stores, names, modules, patcher, toasts, load, header, loaded, ...chat, clean };
}

const saved = JSON.stringify({ id: "9", username: "copied", globalName: "Copied Name", discriminator: "0", badges: [] });
const custom = (extra = {}) => ({ username: "typed", displayName: "Typed Name", ...extra });
const copier = (extra = {}) => ({ saved, ...extra });

for (const [key, storage, name, tag] of [["custom", custom, "Typed Name", "typed"], ["copier", copier, "Copied Name", "copied"]]) {
    const solo = { skip: CODE[key] ? false : "not in this checkout" };

    test(`${key}: off at first, and the switch turns it on and off`, solo, () => {
        const w = world();
        const p = w.load(CODE[key], storage());
        p.on();
        assert.equal(w.header(), name);
        assert.equal(p.row("Show @username").props.value, false);
        const emits = w.stores.UserStore.emits;
        p.flip(true);
        assert.ok(w.stores.UserStore.emits > emits);
        assert.equal(w.header(), `${name} (@${tag})`);
        assert.equal(w.header(), `${name} (@${tag})`, "no second tag on the next draw");
        p.flip(false);
        assert.equal(w.header(), name);
    });

    test(`${key}: only your own messages at first, and other people with the second switch`, solo, () => {
        const w = world();
        const p = w.load(CODE[key], storage({ showTag: true }));
        const people = ["3", "4", "5", FRIEND];
        p.on();
        assert.deepEqual(people.map(id => w.header(id)), ["Same", "Robot", "Hook", "Best Friend"]);
        assert.equal(w.header(), `${name} (@${tag})`);
        p.flipOthers(true);
        const seen = people.map(id => w.header(id));
        assert.deepEqual(seen, ["Same", "Robot#1234", "Hook", "Best Friend (@friend)"]);
        assert.equal(w.header("4", { serverNick: "Bot" }), "Bot (Robot#1234)");
        assert.deepEqual(new w.RowManager().generate({ rowType: 2 }), { type: 2, text: "divider" });
        p.flip(false);
        assert.deepEqual(people.map(id => w.header(id)), ["Same", "Robot", "Hook", "Best Friend"]);
        const tag2 = world();
        tag2.load(showTag, {}).on();
        assert.deepEqual(people.map(id => tag2.header(id)), seen, "the same as Show Tag");
    });

    test(`${key}: replies and server nicknames`, solo, () => {
        const w = world();
        w.load(CODE[key], storage({ showTag: true, tagOthers: true })).on();
        assert.deepEqual(w.header(FRIEND, { reply: { author: w.users[ME], ping: true } }), ["Best Friend (@friend)", `@${name} (@${tag})`]);
        assert.deepEqual(w.header(ME, { reply: { author: w.users[FRIEND] } }), [`${name} (@${tag})`, "Best Friend (@friend)"]);
        assert.equal(w.header(ME, { serverNick: "Nick" }), `Nick (@${tag})`);
    });

    test(`${key}: with Show Tag there is one tag, in any load order and mode`, solo, () => {
        for (const first of [true, false]) for (const onlyUsername of [true, false]) for (const nick of [undefined, "Real Me"]) {
            const w = world({ nick });
            const p = w.load(CODE[key], storage({ showTag: true }));
            const other = w.load(showTag, { onlyUsername });
            (first ? [p, other] : [other, p]).forEach(plugin => plugin.on());
            for (let draw = 0; draw < 3; draw++) {
                assert.deepEqual(w.header(ME, { reply: { author: w.users[ME], ping: true } }), [`${name} (@${tag})`, `@${name} (@${tag})`]);
            }
            other.off(); other.on(); // Show Tag moves to the end
            assert.equal(w.header(), `${name} (@${tag})`);
            other.off();
            assert.equal(w.header(), `${name} (@${tag})`);
            p.off();
            assert.ok(w.clean());
        }
    });

    test(`${key}: unload puts everything back, and a second load works`, solo, () => {
        const w = world();
        const p = w.load(CODE[key], storage({ showTag: true }));
        p.on(); w.header(); p.on(); w.header(); p.off();
        assert.ok(w.clean());
        assert.equal(globalThis[Symbol.for("kkaixzz.distra.names")], undefined);
        assert.equal(w.header(), "Real Me");
    });

    test(`${key}: the status says what is going on`, solo, () => {
        const w = world();
        const p = w.load(CODE[key], storage());
        p.on();
        assert.match(p.status(), /^Off\. Discord's message list was found/);
        p.flip(true);
        assert.match(p.status(), /not drawn a message yet/);
        w.openChat("general");
        w.say("general", FRIEND, "hi");
        assert.match(p.status(), /1 messages drawn, but none of yours yet/);
        w.say("general", ME, "hello");
        assert.equal(p.status(), `Working. Last one: ${name} (@${tag})`);
        const real = w.stores.UserStore.getCurrentUser;
        w.stores.UserStore.getUser = () => { throw new Error("changed by Discord"); };
        w.say("general", ME, "reply", { reply: { id: "x", author: w.users[ME] } });
        assert.equal(p.status(), "Error: changed by Discord");
        w.stores.UserStore.getUser = id => w.users[id];
        w.stores.UserStore.getCurrentUser = real;
        p.check();
        assert.match(p.status(), /^Working/);
    });

    test(`${key}: a message list that is missing is explained, and looked for again`, solo, context => {
        context.mock.timers.enable({ apis: ["setTimeout"] });
        const w = world({ noRows: true });
        const p = w.load(CODE[key], storage({ showTag: true }));
        const chat = w.openChat("general");
        w.say("general", ME, "Test yes");
        p.on();
        assert.equal(w.header(), name);
        assert.match(p.status(), /^Not working: Discord's message list was not found/);
        w.loaded.rows = true;
        context.mock.timers.tick(3000);
        assert.match(p.status(), /^Working/);
        assert.deepEqual(chat.names(), [`${name} (@${tag})`]);
        p.off();
        assert.ok(w.clean());

        const late = world({ noRows: true });
        const q = late.load(CODE[key], storage({ showTag: true }));
        q.on();
        late.loaded.rows = true;
        q.check();
        assert.equal(late.header(), `${name} (@${tag})`, "a tap on the status looks again too");
        q.off();
        context.mock.timers.tick(3000);
        assert.ok(late.clean(), "nothing starts after unload");
    });

    test(`${key}: the message list is also found by its file`, solo, () => {
        const w = world({ byPath: true });
        w.load(CODE[key], storage({ showTag: true })).on();
        assert.equal(w.header(), `${name} (@${tag})`);
    });

    test(`${key}: a chat that is already open changes at once, new messages too, in servers and DMs`, solo, () => {
        for (const guild of ["77", null]) {
            const w = world({ me: { primaryGuild: { identityGuildId: "77", tag: "CBRI", badge: "b" } } });
            const p = w.load(CODE[key], storage());
            p.on();
            const chat = w.openChat("chat");
            const first = w.say("chat", ME, "before", { guild });
            w.say("chat", FRIEND, "hi", { guild, reply: first });
            const copy = JSON.stringify(first);
            assert.deepEqual(chat.names(), [name, "Best Friend"]);
            p.flip(true);
            assert.deepEqual(chat.names(), [`${name} (@${tag})`, "Best Friend"]);
            assert.equal(chat.rows()[1].referencedMessage.message.username, `${name} (@${tag})`);
            w.say("chat", ME, "after", { guild });
            assert.deepEqual(chat.names(), [`${name} (@${tag})`, "Best Friend", `${name} (@${tag})`]);
            const draws = chat.draws();
            w.say("chat", FRIEND, "one more", { guild });
            assert.equal(chat.draws(), draws + 1, "only the new message is drawn, not the whole chat");
            assert.equal(chat.rows()[0].clanTag, "CBRI");
            assert.equal(JSON.stringify(first), copy, "the message itself is not changed");
            p.flip(false);
            assert.equal(chat.names()[0], name);
            p.flip(true);
            p.off();
            assert.equal(chat.names()[0], "Real Me", "turning the plugin off shows the real name at once");
            assert.ok(w.clean());
        }
    });

    test(`${key}: a server nickname keeps its place and gets the tag`, solo, () => {
        const w = world();
        const p = w.load(CODE[key], storage());
        p.on();
        const chat = w.openChat("general");
        w.say("general", ME, "Test yes", { serverNick: "\u{1F37F}" });
        p.flip(true);
        assert.deepEqual(chat.names(), [`\u{1F37F} (@${tag})`]);
    });
}

// The report from a real iPhone: a server channel, the name is only an emoji, the server tag CBRI is next to
// it, and the message "Test yes" was on screen without (@username).
const PHONE = { me: { username: "prod.kaixzz", globalName: "Anto", primaryGuild: { identityGuildId: "77", tag: "CBRI", badge: "b" } } };
const POPCORN = "\u{1F37F}";
const phoneCases = [
    ["custom", "an emoji as display name", PHONE, { username: "", displayName: POPCORN }, "prod.kaixzz"],
    ["custom", "an emoji as both names", PHONE, { username: POPCORN, displayName: POPCORN }, POPCORN],
    ["custom", "an emoji as username, on an account without a display name", { me: { ...PHONE.me, globalName: null } }, { username: POPCORN, displayName: "" }, POPCORN],
    ["copier", "a copied emoji name", PHONE, { saved: JSON.stringify({ id: "9", username: "popcorn", globalName: POPCORN, discriminator: "0", badges: [] }) }, "popcorn"],
    ["copier", "a copied person whose names are the same", PHONE, { saved: JSON.stringify({ id: "9", username: POPCORN, globalName: null, discriminator: "0", badges: [] }) }, POPCORN],
];
for (const [key, title, account, storage, tag] of phoneCases) {
    test(`${key}: the phone screenshot, with ${title}`, { skip: CODE[key] ? false : "not in this checkout" }, () => {
        const w = world(account);
        const p = w.load(CODE[key], { ...storage });
        p.on();
        const general = w.openChat("general");
        w.say("general", ME, "Test yes");
        assert.deepEqual([general.rows()[0].username, general.rows()[0].clanTag], [POPCORN, "CBRI"], "the screenshot");
        p.flip(true);
        assert.deepEqual([general.rows()[0].username, general.rows()[0].clanTag], [`${POPCORN} (@${tag})`, "CBRI"]);
        assert.equal(general.rows()[0].content[0].content, "Test yes");
        assert.equal(p.status(), `Working. Last one: ${POPCORN} (@${tag})`);
        w.say("general", ME, "Test two");
        assert.deepEqual(general.names(), [`${POPCORN} (@${tag})`, `${POPCORN} (@${tag})`]);
    });
}

test("both plugins: open chats follow every change, with one tag", both, () => {
    for (const customFirst of [true, false]) {
        const w = world();
        const a = w.load(CODE.custom, custom());
        const b = w.load(CODE.copier, copier());
        (customFirst ? [a, b] : [b, a]).forEach(plugin => plugin.on());
        const chat = w.openChat("general");
        w.say("general", ME, "Test yes");
        const is = (text, step) => assert.deepEqual(chat.names(), [text], step);
        is("Typed Name", "start");
        b.flip(true); is("Typed Name (@typed)", "switch in Profile Copier");
        a.flip(true); is("Typed Name (@typed)", "switch in both");
        assert.match(b.status(), /^Drawn by Custom Username/);
        a.row("Use my real name").props.onPress(); is("Copied Name (@copied)", "typed names cleared");
        b.row("Reset to my profile").props.onPress(); is("Real Me (@realme)", "copy reset");
        a.flip(false); is("Real Me (@realme)", "switch still on in Profile Copier");
        assert.match(b.status(), /^Working/);
        b.flip(false); is("Real Me", "both switches off");
        a.flip(true); b.off(); is("Real Me (@realme)", "Profile Copier off");
        a.off(); is("Real Me", "both off");
        assert.ok(w.clean());
    }
});

test("both plugins: typed names win and there is one tag, in both load orders", both, () => {
    for (const customFirst of [true, false]) for (const tags of [[true, true], [true, false], [false, true]]) for (const withShowTag of [0, 1, 2]) {
        const w = world();
        const a = w.load(CODE.custom, custom({ showTag: tags[0], tagOthers: tags[0] }));
        const b = w.load(CODE.copier, copier({ showTag: tags[1], tagOthers: tags[1] }));
        const order = customFirst ? [a, b] : [b, a];
        if (withShowTag) order.splice(withShowTag === 1 ? 0 : 2, 0, w.load(showTag, {}));
        order.forEach(plugin => plugin.on());
        assert.equal(w.header(), "Typed Name (@typed)");
        assert.equal(w.names.default.useUserTag(w.users[ME]), "typed");
        assert.equal(w.header(FRIEND), "Best Friend (@friend)");
        order.forEach(plugin => plugin.off());
        assert.ok(w.clean());
    }
});

test("both plugins: clearing, turning off and resetting hand over to the other one", both, () => {
    for (const customFirst of [true, false]) {
        const w = world();
        const a = w.load(CODE.custom, custom({ showTag: true }));
        const b = w.load(CODE.copier, copier({ showTag: true }));
        (customFirst ? [a, b] : [b, a]).forEach(plugin => plugin.on());
        assert.ok(b.row("Your name comes from Custom Username"));
        a.off();
        assert.equal(w.header(), "Copied Name (@copied)");
        assert.equal(b.row("Your name comes from Custom Username"), undefined);
        a.on();
        assert.equal(w.header(), "Typed Name (@typed)");
        a.row("Use my real name").props.onPress();
        assert.match(w.toasts.at(-1), /Profile Copier sets your name now/);
        assert.equal(w.header(), "Copied Name (@copied)");
        assert.equal(a.row("Username").props.subLabel, "copied (Profile Copier)");
        b.row("Reset to my profile").props.onPress();
        assert.equal(w.header(), "Real Me (@realme)");
        b.off();
        assert.equal(w.header(), "Real Me (@realme)");
        a.off();
        assert.ok(w.clean());
    }
});

test("both plugins: names never mix, and sent mentions stay real", both, () => {
    const w = world();
    const a = w.load(CODE.custom, { username: "typed", displayName: "", showTag: true });
    const b = w.load(CODE.copier, copier());
    b.on(); a.on();
    assert.equal(w.header(), "Real Me (@typed)");
    assert.equal(w.modules[1].getMentionTextWithUser(), "realme");
    b.row("Reset to my profile").props.onPress();
    assert.match(w.toasts.at(-1), /Custom Username still sets your name/);
    assert.equal(w.header(), "Real Me (@typed)");
});
