// Runs the plugin against small stand-ins for Distra and Discord. Run with: node --test
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const code = read("index.js");
const ME = "100000000000000001";
const SRC = "200000000000000002";
const BARE = "300000000000000003";
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

/** before/after/instead with the behavior of Distra's patcher: undefined keeps the original value. */
function createPatcher() {
    const live = new Set();
    const make = wrap => (method, parent, callback) => {
        if (typeof parent?.[method] !== "function") throw new TypeError(`cannot patch ${method}`);
        const original = parent[method];
        const patched = function (...args) { return wrap(this, args, original, callback); };
        parent[method] = patched;
        const undo = () => { live.delete(undo); parent[method] = original; return true; };
        live.add(undo);
        return undo;
    };
    return {
        live,
        before: make((self, args, original, cb) => original.apply(self, cb.call(self, args) ?? args)),
        after: make((self, args, original, cb) => { const ret = original.apply(self, args); const next = cb.call(self, args, ret); return next === undefined ? ret : next; }),
        instead: make((self, args, original, cb) => cb.call(self, args, original)),
    };
}

class DisplayProfile {
    constructor(profile) { Object.assign(this, profile); this._userProfile = profile; }
    get canEditThemes() { return this._userProfile.premiumType === 2; }
    get primaryColor() { return this.themeColors?.[0] ?? this.accentColor; }
    isUsingGuildMemberBanner() { return false; }
    getBannerURL({ canAnimate, size }) { return avatarFunctions.getUserBannerURL({ id: this.userId, banner: this.banner, canAnimate, size }); }
    getPreviewBanner(pending) { return pending === undefined ? this.getBannerURL({}) : "pending"; }
    getPreviewBio(pending) { return pending ?? this._userProfile.bio; }
    getPreviewPronouns(pending) { return pending ?? this._userProfile.pronouns; }
    getPreviewThemeColors(pending) { return pending ?? this.themeColors; }
    getBadges() { return [...this._userProfile.badges]; }
}

const extension = (hash, animate) => (animate && hash.startsWith("a_") ? "webp?animated=true" : "webp");
const avatarFunctions = {
    getUserAvatarURL: (user, animate) => user.avatar ? `avatars/${user.id}/${user.avatar}.${extension(user.avatar, animate)}` : `default/${user.id}`,
    getUserBannerURL: ({ id, banner, canAnimate }) => banner ? `banners/${id}/${banner}.${extension(banner, canAnimate)}` : undefined,
    getGuildMemberAvatarURLSimple: ({ guildId, userId, avatar }) => `guilds/${guildId}/${userId}/${avatar}`,
};

function setup({ storage = {}, without = [], users: extraUsers = {}, fetchFails = false } = {}) {
    const requests = [];
    const toasts = [];
    const freeze = value => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } return value; };
    const users = {
        [ME]: { id: ME, username: "me", globalName: "Me", discriminator: "0", avatar: "myavatar", avatarDecoration: null, nameplate: null, primaryGuild: null },
        [SRC]: { id: SRC, username: "source", globalName: "Source Name", discriminator: "0", avatar: "a_srcavatar", avatarDecoration: { asset: "deco", skuId: "1" }, nameplate: { skuId: "2", src: "np", imgAlt: "x", palette: { name: "p" } }, primaryGuild: { identityGuildId: "9", identityEnabled: true, tag: "TAG", badge: "b" } },
        [BARE]: { id: BARE, username: "bare", globalName: null, discriminator: "0", avatar: null },
        ...extraUsers,
    };
    const profiles = {
        [ME]: { userId: ME, banner: "mybanner", bio: "my bio", pronouns: "me/me", accentColor: 1, themeColors: null, badges: [{ id: "mine", icon: "i", description: "Mine" }], premiumType: 0 },
        [SRC]: { userId: SRC, banner: "a_srcbanner", bio: "src bio", pronouns: "they/them", accentColor: 5, themeColors: [10, 20], badges: [{ id: "staff", icon: "s", description: "Staff" }], profileEffect: { skuId: "3" }, profileFrame: null, premiumType: 2 },
        [BARE]: { userId: BARE, banner: null, bio: "", pronouns: "", accentColor: null, themeColors: null, badges: [] },
    };
    freeze(users[ME]); freeze(profiles[ME]);
    const hidden = {};
    const store = (data, method) => ({ emits: 0, emitChange() { this.emits++; }, [method]: id => data[id] });
    const stores = {
        UserStore: { ...store(users, "getUser"), getCurrentUser: () => users[ME] },
        UserProfileStore: store(profiles, "getUserProfile"),
        GuildMemberStore: store({}, "getMember"),
        ThemeStore: { theme: "dark" },
    };
    const helpers = {
        getName: user => user.globalName ?? user.username, useName: user => user.globalName ?? user.username,
        getGlobalName: user => user.globalName, getFormattedName: user => user.globalName ?? user.username,
        useUserTag: user => user.username, getUserTag: user => user.username,
    };
    const cache = new Map();
    const display = (id) => { if (!profiles[id]) return null; if (!cache.has(id)) cache.set(id, new DisplayProfile(profiles[id])); return cache.get(id); };
    const Page = () => null;
    const names = { ...helpers, nameFromUser: () => "", default: { ...helpers } };
    const avatars = { ...avatarFunctions, default: { ...avatarFunctions, getUserAvatarSource: (user, animate) => ({ uri: avatarFunctions.getUserAvatarURL(user, animate) }) } };
    const suggestion = () => `${names.default.getName(users[ME])}'s server`;
    const files = {
        "utils/AvatarUtils.tsx": avatars,
        "utils/GuildUtils.tsx": { getGuildNameSuggestion: suggestion, default: { getGuildNameSuggestion: suggestion } },
        "modules/user_profile/hooks/useDisplayProfile.tsx": { default: display, useDisplayProfileWithFetchEffect: display, getDisplayProfile: display },
        "modules/user_profile/native/UserProfilePrimaryInfo.tsx": { default: props => props },
        "modules/collectibles/avatar_decorations/useAvatarDecoration.tsx": { useAvatarDecoration: user => user.avatarDecoration, getAvatarDecoration: user => user.avatarDecoration },
        "modules/collectibles/nameplates/hooks/useNameplate.tsx": { useNameplate: ({ user }) => user.nameplate },
        "modules/user_profile/native/UserProfileEditForm.tsx": { default: () => React.createElement(Page, null) },
        "modules/user_profile/native/GuildProfileEditForm.tsx": { default: () => React.createElement(Page, null) },
        "modules/user_profile/native/UserProfileOverflowMenu.tsx": { default: () => React.createElement("Provider", null, React.createElement("View", null, React.createElement("ContextMenu", { items: [[{ label: "Copy Username", action() { } }], []] }))) },
    };
    const complete = { getAutocompleteResultText: () => `@${names.default.getUserTag(users[ME])}`, getMentionTextWithUser: () => `@${names.default.getUserTag(users[ME])}` };
    const parser = { unparse: () => names.default.getUserTag(users[ME]), unparseWithMeta: () => "", parsePreprocessor() { } };
    const actions = {
        fetchProfile: async id => { requests.push(["fetchProfile", id]); if (fetchFails || !hidden[id]) throw new Error("404"); Object.assign(users, { [id]: hidden[id].user }); Object.assign(profiles, { [id]: hidden[id].profile }); },
        getUser: async id => { requests.push(["getUser", id]); if (!hidden[id]) throw new Error("404"); users[id] = hidden[id].user; },
    };
    const propModules = [names, avatars, complete, parser, actions, { TableRow: "TableRow", TableRowGroup: "TableRowGroup", Stack: "Stack", TableSwitchRow: "TableSwitchRow" }];
    let effects = [];
    const React = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) } }),
        useState: value => { const box = state.get("s" + state.at) ?? { v: value }; state.set("s" + state.at++, box); return [box.v, next => { box.v = next; }]; },
        useReducer: () => [0, () => { }],
        useRef: value => ({ current: value }),
        useEffect: run => { effects.push(run()); },
    };
    const state = Object.assign(new Map(), { at: 0 });
    const patcher = createPatcher();
    const vendetta = {
        patcher, plugin: { storage }, logger: { warn() { } }, ui: { toasts: { showToast: message => toasts.push(message) } },
        metro: {
            common: { React, ReactNative: { View: "View", Text: "Text", ScrollView: "ScrollView", TextInput: "TextInput", TouchableOpacity: "TouchableOpacity" } },
            findByStoreName: name => without.includes(name) ? undefined : stores[name],
            findByProps: (...props) => props.some(prop => without.includes(prop)) ? undefined : propModules.find(m => props.every(prop => m[prop] != null)),
            findByName: () => undefined,
        },
    };
    globalThis.distra = { metro: { findByFilePath: path => without.some(w => path.includes(w)) ? undefined : files[path] }, reload() { } };
    const plugin = new Function("vendetta", `return ${code}`)(vendetta);
    const settings = () => { state.at = 0; return flatten(plugin.settings()); };
    const view = () => display(ME) && files["modules/user_profile/hooks/useDisplayProfile.tsx"].default(ME);
    const menu = id => files["modules/user_profile/native/UserProfileOverflowMenu.tsx"].default({ user: users[id] });
    const menuItems = id => menu(id).props.children.props.children.props.items[0];
    const copy = async id => { menuItems(id).find(item => item.label.startsWith("Copy profile")).action(); await tick(); };
    return { plugin, patcher, users, profiles, hidden, stores, names, avatars, files, complete, parser, requests, toasts, storage, settings, view, menuItems, copy, React, effects: () => effects, display };
}

function flatten(node, out = []) {
    if (Array.isArray(node)) node.forEach(child => flatten(child, out));
    else if (node?.props) { out.push(node); flatten(node.props.children, out); }
    return out;
}
const byLabel = (nodes, label) => nodes.find(node => node.props.label === label);

/** What is on screen for your own profile. */
function screen(d) {
    const p = d.view();
    return {
        name: d.names.default.useName(d.users[ME]), tag: d.names.default.useUserTag(d.users[ME]),
        avatar: d.avatars.default.getUserAvatarURL(d.users[ME], true), banner: p.getBannerURL({ canAnimate: true, size: 600 }),
        colors: p.getPreviewThemeColors(undefined), themed: p.canEditThemes, accent: p.accentColor,
        bio: p.getPreviewBio(undefined), pronouns: p.getPreviewPronouns(undefined), effect: p.profileEffect?.skuId,
        badges: p.getBadges().map(b => b.description),
        decoration: d.files["modules/collectibles/avatar_decorations/useAvatarDecoration.tsx"].useAvatarDecoration(d.users[ME])?.asset,
        nameplate: d.files["modules/collectibles/nameplates/hooks/useNameplate.tsx"].useNameplate({ user: d.users[ME] })?.src,
        serverTag: d.files["modules/user_profile/native/UserProfilePrimaryInfo.tsx"].default({ user: d.users[ME], badges: [] }).primaryGuildOverride?.tag,
    };
}
const REAL = { name: "Me", tag: "me", avatar: `avatars/${ME}/myavatar.webp`, banner: `banners/${ME}/mybanner.webp`, colors: null, themed: false, accent: 1, bio: "my bio", pronouns: "me/me", effect: undefined, badges: ["Mine"], decoration: undefined, nameplate: undefined, serverTag: undefined };
const MAIN = { ...REAL, name: "Source Name", tag: "source", avatar: `avatars/${SRC}/a_srcavatar.webp?animated=true`, banner: `banners/${SRC}/a_srcbanner.webp?animated=true`, colors: [10, 20], themed: true, accent: 5 };

test("the manifest matches the code", () => {
    const manifest = JSON.parse(read("manifest.json"));
    assert.equal(manifest.main, "index.js");
    assert.equal(manifest.hash, createHash("sha256").update(code).digest("hex"));
    for (const key of ["name", "description", "version"]) assert.equal(typeof manifest[key], "string");
    assert.ok(manifest.authors[0].name);
    assert.ok(code.startsWith("("));
});

test("loads cleanly and changes nothing before a copy", () => {
    const d = setup();
    d.plugin.onLoad();
    assert.deepEqual(screen(d), REAL);
    assert.equal(d.settings().some(node => node.props.label === "Problem"), false);
});

test("copy from the profile menu shows the main parts, animated ones included", async () => {
    const d = setup();
    d.plugin.onLoad();
    await d.copy(SRC);
    assert.deepEqual(screen(d), MAIN);
    assert.equal(d.view().primaryColor, 10);
    assert.equal(d.requests.length, 0, "a loaded profile needs no request");
    assert.ok(d.stores.UserProfileStore.emits > 0);
    assert.equal(d.view(), d.view(), "the stand-in is stable between renders");
});

test("every toggle changes its own part and nothing else", async () => {
    const all = { ...MAIN, bio: "src bio", pronouns: "they/them", effect: "3", badges: ["Staff"], decoration: "deco", nameplate: "np", serverTag: "TAG" };
    const fields = { Username: ["tag"], "Display name": ["name"], "Profile picture": ["avatar"], Banner: ["banner"], "Profile colors": ["colors", "themed", "accent"], "About me": ["bio"], Pronouns: ["pronouns"], "Avatar decoration": ["decoration"], "Profile effect and frame": ["effect"], Nameplate: ["nameplate"], "Server tag": ["serverTag"], Badges: ["badges"] };
    const d = setup();
    d.plugin.onLoad();
    await d.copy(SRC);
    const set = (label, value) => byLabel(d.settings(), label).props.onValueChange(value);
    Object.keys(fields).forEach(label => set(label, true));
    assert.deepEqual(screen(d), all);
    for (const [label, keys] of Object.entries(fields)) {
        set(label, false);
        const expected = { ...all };
        keys.forEach(key => { expected[key] = REAL[key]; });
        assert.deepEqual(screen(d), expected, label);
        set(label, true);
    }
    Object.keys(fields).forEach(label => set(label, false));
    assert.deepEqual(screen(d), REAL);
});

test("parts the other person does not have stay yours", async () => {
    const d = setup();
    d.plugin.onLoad();
    d.settings().filter(node => node.type === "TableSwitchRow").forEach(node => node.props.onValueChange(true));
    await d.copy(BARE);
    assert.deepEqual(screen(d), { ...REAL, name: "bare", tag: "bare", avatar: `default/${BARE}` });
    assert.match(byLabel(d.settings(), "Banner").props.subLabel, /don't have/);
});

test("reset brings everything back, from settings and from your own menu", async () => {
    const d = setup();
    d.plugin.onLoad();
    assert.equal(d.menuItems(ME).length, 1, "no reset item when nothing is copied");
    await d.copy(SRC);
    byLabel(d.settings(), "Reset to my profile").props.onPress();
    assert.deepEqual(screen(d), REAL);
    await d.copy(SRC);
    d.menuItems(ME).find(item => item.label === "Reset to my profile").action();
    assert.deepEqual(screen(d), REAL);
    assert.equal(d.storage.saved, "");
});

test("the look survives a restart", async () => {
    const first = setup();
    first.plugin.onLoad();
    await first.copy(SRC);
    const storage = JSON.parse(JSON.stringify(first.storage));
    const second = setup({ storage });
    second.plugin.onLoad();
    assert.deepEqual(screen(second), MAIN);
    storage.parts = { badges: true, tag: true, decoration: true, nameplate: true, effect: true };
    const third = screen(setupLoaded(storage));
    assert.deepEqual([third.badges, third.serverTag, third.decoration, third.nameplate, third.effect], [["Staff"], "TAG", "deco", "np", "3"]);
});
function setupLoaded(storage) { const d = setup({ storage }); d.plugin.onLoad(); return d; }

test("broken saved data is ignored", () => {
    for (const saved of ["{", "null", "[]", "5", "{}", 7]) assert.deepEqual(screen(setupLoaded({ saved, parts: "x" })), REAL);
});

test("unload removes every patch and shows the real profile", async () => {
    const d = setup();
    const before = { useName: d.names.default.useName, menu: d.files["modules/user_profile/native/UserProfileOverflowMenu.tsx"].default };
    d.plugin.onLoad();
    await d.copy(SRC);
    assert.ok(d.patcher.live.size > 10);
    d.plugin.onUnload();
    assert.equal(d.patcher.live.size, 0);
    assert.equal(d.names.default.useName, before.useName);
    assert.equal(d.files["modules/user_profile/native/UserProfileOverflowMenu.tsx"].default, before.menu);
    assert.deepEqual(screen(d), REAL);
    d.plugin.onLoad();
    assert.deepEqual(screen(d), MAIN);
});

test("other people never change, and ids are never changed", async () => {
    const d = setup();
    d.plugin.onLoad();
    await d.copy(SRC);
    assert.equal(d.names.default.useName(d.users[BARE]), "bare");
    assert.equal(d.avatars.default.getUserAvatarURL(d.users[BARE]), `default/${BARE}`);
    assert.equal(d.display(SRC).getPreviewBio(), "src bio");
    assert.equal(d.view().userId, ME);
    assert.equal(d.users[ME].id, ME);
    assert.equal(d.stores.UserStore.getCurrentUser(), d.users[ME]);
});

test("a picture set for one server is covered too", async () => {
    const d = setup();
    d.plugin.onLoad();
    const ask = userId => d.avatars.default.getGuildMemberAvatarURLSimple({ guildId: "9", userId, avatar: "server", canAnimate: true });
    assert.equal(ask(ME), `guilds/9/${ME}/server`);
    await d.copy(SRC);
    assert.equal(ask(ME), MAIN.avatar);
    assert.equal(ask(BARE), `guilds/9/${BARE}/server`);
});

test("text that can be sent keeps the real name", async () => {
    const d = setup();
    d.plugin.onLoad();
    await d.copy(SRC);
    assert.equal(d.names.default.getUserTag(d.users[ME]), "source");
    assert.equal(d.complete.getMentionTextWithUser(), "@me");
    assert.equal(d.complete.getAutocompleteResultText(), "@me");
    assert.equal(d.parser.unparse(), "me");
    assert.equal(d.names.default.getUserTag(d.users[ME], { identifiable: "always" }), "me");
    assert.equal(d.files["utils/GuildUtils.tsx"].default.getGuildNameSuggestion(), "Me's server");
    assert.equal(d.names.default.getName(d.users[ME]), "Source Name");
});

test("edit pages always see the real profile", async () => {
    const d = setup();
    d.plugin.onLoad();
    await d.copy(SRC);
    const guard = d.files["modules/user_profile/native/UserProfileEditForm.tsx"].default();
    guard.type(guard.props);
    assert.deepEqual(screen(d), REAL);
    d.effects().at(-1)();
    assert.deepEqual(screen(d), MAIN);
});

test("without a guard on edit pages, the profile page is left alone", async () => {
    const d = setup({ without: ["GuildProfileEditForm"] });
    d.plugin.onLoad();
    await d.copy(SRC);
    assert.equal(d.view().getPreviewBio(), "my bio");
    assert.equal(d.view().banner, "mybanner");
    assert.equal(screen(d).avatar, MAIN.avatar);
    assert.ok(byLabel(d.settings(), "Problem"));
});

test("copy with a user id loads the profile once", async () => {
    const d = setup();
    const id = "400000000000000004";
    d.hidden[id] = { user: { id, username: "far", globalName: "Far Away", avatar: "x" }, profile: { userId: id, banner: "farbanner", badges: [] } };
    d.plugin.onLoad();
    d.settings().find(node => node.type === "TextInput").props.onChangeText(` ${id} `);
    byLabel(d.settings(), "Copy this profile").props.onPress();
    await tick();
    assert.deepEqual(d.requests, [["fetchProfile", id]]);
    assert.equal(screen(d).name, "Far Away");
    assert.equal(screen(d).banner, `banners/${id}/farbanner.webp`);
});

test("a closed profile still gives the public parts, and unknown users do nothing", async () => {
    const d = setup({ fetchFails: true });
    const id = "400000000000000004";
    d.hidden[id] = { user: { id, username: "closed", globalName: null, avatar: "x", banner: "b" } };
    d.plugin.onLoad();
    const enter = async value => {
        d.settings().find(node => node.type === "TextInput").props.onChangeText(value);
        byLabel(d.settings(), "Copy this profile").props.onPress();
        await tick();
    };
    await enter(id);
    assert.equal(screen(d).name, "closed");
    assert.equal(screen(d).banner, `banners/${id}/b.webp`);
    await enter("500000000000000005");
    assert.equal(screen(d).name, "closed");
    assert.match(d.toasts.at(-1), /could not be loaded/);
    await enter("hello");
    assert.match(d.toasts.at(-1), /Enter a user ID/);
    await enter(ME);
    assert.match(d.toasts.at(-1), /your own/);
});

test("a copy that is still loading does not come back after reset or unload", async () => {
    for (const stop of ["reset", "unload"]) {
        const d = setup();
        const id = "400000000000000004";
        d.hidden[id] = { user: { id, username: "late", avatar: "x" }, profile: { userId: id, badges: [] } };
        d.plugin.onLoad();
        d.settings().find(node => node.type === "TextInput").props.onChangeText(id);
        const nodes = d.settings();
        byLabel(nodes, "Copy this profile").props.onPress();
        if (stop === "reset") byLabel(nodes, "Reset to my profile").props.onPress(); else d.plugin.onUnload();
        await tick();
        assert.deepEqual(screen(d), REAL);
        assert.ok(!d.storage.saved);
    }
});

test("missing Discord functions are reported and never crash", async () => {
    for (const without of [["nameFromUser"], ["getUserAvatarURL", "AvatarUtils"], ["useDisplayProfile"], ["UserProfileOverflowMenu"], ["useNameplate", "useAvatarDecoration", "UserProfilePrimaryInfo"], ["UserStore"], ["TableRow", "TableSwitchRow"], ["getMentionTextWithUser", "GuildUtils"]]) {
        const d = setup({ without });
        d.plugin.onLoad();
        d.settings();
        if (!without.includes("UserStore") && !without.includes("UserProfileOverflowMenu")) await d.copy(SRC);
        screen(d);
        d.settings();
        d.plugin.onUnload();
        assert.equal(d.patcher.live.size, 0);
    }
});

test("no token access, no own network calls, no remote code", () => {
    assert.doesNotMatch(code, /token["'`]|getToken|authorization|fetch\(|XMLHttpRequest|WebSocket|sendMessage|HTTP\.|\beval\b|new Function|https?:\/\//i);
});
