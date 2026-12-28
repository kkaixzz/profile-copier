// @username in chat, and how Custom Username, Profile Copier and Show Tag get along.
// Run with: node --test
// This file is the same in both repositories. Put distra-custom-username and profile-copier next to
// each other to run every test. With only one of them, the tests that need both are skipped.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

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

function world({ noRows = false, nick } = {}) {
    delete globalThis[Symbol.for("kkaixzz.distra.names")];
    const users = Object.fromEntries([
        { id: ME, username: "realme", globalName: "Real Me", discriminator: "0" },
        { id: FRIEND, username: "friend", globalName: "Best Friend", discriminator: "0" },
        { id: "3", username: "same", globalName: "Same", discriminator: "0" },
        { id: "4", username: "Robot", globalName: null, discriminator: "1234", bot: true, tag: "Robot#1234" },
        { id: "5", username: "Hook", globalName: null, discriminator: "0000", bot: true, tag: "Hook#0000" },
    ].map(user => [user.id, Object.freeze(user)]));
    const store = extra => ({ emits: 0, emitChange() { this.emits += 1; }, ...extra });
    const stores = {
        UserStore: store({ getCurrentUser: () => users[ME], getUser: id => users[id] }),
        GuildMemberStore: store(), UserProfileStore: store({ getUserProfile: () => undefined }), ThemeStore: { theme: "dark" },
    };
    const getName = user => user.globalName || user.username;
    const helpers = { getName, useName: getName, getFormattedName: getName, getGlobalName: user => user.globalName, useUserTag: user => user.username, getUserTag: user => user.username };
    const names = { ...helpers, nameFromUser: getName, default: { ...helpers } };
    const build = (message, reply) => ({
        username: (reply && message.ping ? "@" : "") + (message.serverNick ?? names.default.getName(message.author)), authorId: message.author.id, usernameColor: 7,
        referencedMessage: message.reply ? { message: build(message.reply, true) } : undefined,
    });
    class RowManager { generate(row) { return row.rowType === 1 ? { rowType: 1, message: build(row.message) } : { rowType: row.rowType, text: "divider" }; } }
    const original = RowManager.prototype.generate;
    const suggestion = () => names.default.getName(users[ME]);
    const guilds = { getGuildNameSuggestion: suggestion, default: { getGuildNameSuggestion: suggestion } };
    const modules = [
        names, { getAutocompleteResultText() { }, getMentionTextWithUser: () => names.default.getUserTag(users[ME]) }, { unparse() { }, unparseWithMeta() { }, parsePreprocessor() { } },
        { TableRow: "TableRow", TableRowGroup: "Group", Stack: "Stack", TableSwitchRow: "Switch" },
    ];
    globalThis.distra = { reload() { }, metro: { findByFilePath: path => path === "utils/GuildUtils.tsx" ? guilds : undefined } };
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
                findByStoreName: name => stores[name], findByName: name => name === "RowManager" && !noRows ? RowManager : undefined,
            },
        };
        const plugin = typeof code === "function" ? code(vendetta) : new Function("vendetta", `return ${code}`)(vendetta);
        const nodes = () => { const out = []; (function walk(node) { if (Array.isArray(node)) node.forEach(walk); else if (node?.props) { out.push(node); walk(node.props.children); } })(plugin.settings()); return out; };
        const row = label => nodes().find(node => node.props.label === label);
        return { plugin, storage, nodes, row, on: () => plugin.onLoad(), off: () => plugin.onUnload(), flip: value => row("Show @username").props.onValueChange(value) };
    };
    const header = (id = ME, more = {}) => {
        const { message } = new RowManager().generate({ rowType: 1, message: { author: users[id], nick, ...more } });
        return message.referencedMessage ? [message.username, message.referencedMessage.message.username] : message.username;
    };
    return { users, stores, names, modules, patcher, toasts, load, header, RowManager, clean: () => RowManager.prototype.generate === original && patcher.patches.size === 0 };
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

    test(`${key}: other people, bots, webhooks, same names and other rows match Show Tag`, solo, () => {
        const w = world();
        const p = w.load(CODE[key], storage({ showTag: true }));
        p.on();
        const seen = ["3", "4", "5", FRIEND].map(id => w.header(id));
        assert.deepEqual(seen, ["Same", "Robot#1234", "Hook", "Best Friend (@friend)"]);
        assert.equal(w.header("4", { serverNick: "Bot" }), "Bot (Robot#1234)");
        assert.deepEqual(new w.RowManager().generate({ rowType: 2 }), { rowType: 2, text: "divider" });
        const tag2 = world();
        tag2.load(showTag, {}).on();
        assert.deepEqual(["3", "4", "5", FRIEND].map(id => tag2.header(id)), seen);
    });

    test(`${key}: replies and server nicknames`, solo, () => {
        const w = world();
        w.load(CODE[key], storage({ showTag: true })).on();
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

    test(`${key}: unload puts everything back, a second load works, and a missing list is explained`, solo, () => {
        const w = world();
        const p = w.load(CODE[key], storage({ showTag: true }));
        p.on(); w.header(); p.on(); w.header(); p.off();
        assert.ok(w.clean());
        assert.equal(globalThis[Symbol.for("kkaixzz.distra.names")], undefined);
        assert.equal(w.header(), "Real Me");
        const broken = world({ noRows: true });
        const q = broken.load(CODE[key], storage({ showTag: true }));
        q.on();
        assert.equal(broken.header(), name);
        assert.match(q.row("Show @username").props.subLabel, /Not available/);
        q.off();
    });
}

test("both plugins: typed names win and there is one tag, in both load orders", both, () => {
    for (const customFirst of [true, false]) for (const tags of [[true, true], [true, false], [false, true]]) for (const withShowTag of [0, 1, 2]) {
        const w = world();
        const a = w.load(CODE.custom, custom({ showTag: tags[0] }));
        const b = w.load(CODE.copier, copier({ showTag: tags[1] }));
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
