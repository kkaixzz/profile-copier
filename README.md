# Profile Copier for Distra

Copy the look of any Discord profile onto your own, and go back whenever you want. It is a plugin for [Distra](https://github.com/Distra-client/Distra-iOS), a Discord client mod for iPhone.

**Only you see it, on your own device.** Your real Discord profile is not changed, and everyone else keeps seeing the real one.

> **New and not yet tried on a real iPhone.** The plugin was written against Distra's source code and passes its tests in a simulated Discord. If something does not work, the plugin settings show a "Problem" row. Please [report it](https://github.com/kkaixzz/profile-copier/issues).

## What it can copy

| Part | At first |
| --- | --- |
| Username | On |
| Display name | On |
| Profile picture, animated ones too | On |
| Banner, animated or still | On |
| Profile colors | On |
| About me | Off |
| Pronouns | Off |
| Avatar decoration | Off |
| Profile effect and frame | Off |
| Nameplate | Off |
| Server tag | Off |
| Badges | Off |

Each part has its own switch. If the other person does not have a part, such as a banner, yours stays.

## Install

You need Distra on your iPhone. The plugin does not work in the normal Discord app.

1. Copy this address:

   ```
   https://raw.githubusercontent.com/kkaixzz/profile-copier/main/
   ```

2. In Discord, open Distra's plugin page and choose to install a plugin.
3. Paste the address in the **Plugin URL** box and install it.
4. Make sure **Profile Copier** is turned on.

Opening the address in a browser shows an error. That is normal: it is a folder, and Distra finds the files inside it. Distra picks up new versions by itself while auto-update is on for the plugin.

## Copy a profile

1. Open someone's profile.
2. Tap the three dots and choose **Copy profile (only you see it)**.
3. Open your own profile to see the result.

You can also use a user ID: open the settings of Profile Copier, enter it under **Copy with a user ID** and tap **Copy this profile**. To get an ID, turn on Developer Mode in Discord's Advanced settings, then copy it from the person's profile menu.

Choose the parts under **What to copy** in the same settings. The look is saved and comes back after a restart.

## Go back to your own profile

Tap **Reset to my profile**, in the plugin settings or in the three dots menu on your own profile.

Turning the plugin off or uninstalling it also shows your real profile. If you only turn it off, the copied look returns when you turn it on again.

If Custom Username is also on with a name typed in, that name stays until you clear it there.

## Show @username in chat (new in 1.1.0)

Turn on **Show @username** in the plugin settings to see the username after each name above messages, for example `lool (@zen)`. It is off at first.

- On your own messages it shows the username you copied. On other people's messages it shows their real one.
- It follows [Show Tag by Cynosphere](https://github.com/Martinz64/Cynosphere-VendettaPlugins/tree/HEAD/plugins/ShowTag): nothing is added when both names are the same, and older bots get their number, like `Robot#1234`.
- Only you see it.

### Together with other plugins

- **[Custom Username](https://github.com/kkaixzz/distra-custom-username):** the names you type there always win. Copied names show only while both fields there are empty. The two are never mixed. The rest of the copied look, such as the picture and banner, still shows. It does not matter which plugin loads first. Both need to be up to date: Profile Copier 1.1.0 and Custom Username 1.2.0.
- **One tag:** if the switch is on in both plugins, you still get one tag. To hide it, turn it off in both.
- **Show Tag:** while the switch here is on, this tag replaces the one from Show Tag, so you don't need both.

## Good to know

- If a screen still shows the old look, close and reopen it, or tap **Reload Discord** in the plugin settings.
- While you edit your profile, you see your real one. This keeps copied text from being saved to your account.
- Server nicknames are not changed, so a nickname you have in a server can still show there.
- Mentioning yourself uses your real username, because Discord needs it.
- Notifications can show your real name and picture.
- The copy is a snapshot. If the other person changes their profile, copy it again. An old picture can stop loading after they replace it.
- Some people's full profile can't be loaded. You then get only their public parts.
- A Discord update can break the plugin, because it relies on Discord's internal code.

## Privacy and safety

- The plugin never edits your account and does not send the copied profile anywhere.
- It does not read your login token, has no analytics and loads no other code.
- To copy someone, it uses Discord's own way of loading a profile, the same as when you open it.

This is an unofficial plugin, not affiliated with Discord or Distra. **Modified Discord clients are against Discord's Terms of Service**, so use it at your own risk.

## Files

| File | What it is |
| --- | --- |
| [`index.js`](index.js) | The plugin. This is both the readable source and the file Distra installs |
| [`manifest.json`](manifest.json) | Name, version and the SHA-256 of `index.js`, which Distra uses to notice updates |
| [`tests/plugin.test.mjs`](tests/plugin.test.mjs) | Tests in a simulated Discord. Run them with `node --test` |
| [`tests/chat.test.mjs`](tests/chat.test.mjs) | Tests for @username in chat, alone and next to Custom Username and Show Tag |

There is no build step. After changing `index.js`, put its new SHA-256 in `hash` in `manifest.json`.
