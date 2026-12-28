# Changelog

## 1.1.1 (2026-12-27)

Fix: **Show @username** could stay invisible in chat.

- Your own messages now always get the tag. Before, it was left out when your name and username were the same, for example the same emoji.
- Chats that are already open now change right away. Before, only new messages did.
- The settings show **@username status**: whether it works, what is missing, or the error. Tap it to check again.
- The tag is only on your own messages now. **On other people's messages too** is a new switch, off by default.
- If Discord's message list is not ready at startup, the plugin looks again.

Tested with simulated checks that follow Discord's real chat code. Not yet confirmed on a real iPhone.

## 1.1.0 (2026-12-27)

- New: **Show @username** in chat, off by default.
- Works together with [Custom Username](https://github.com/kkaixzz/distra-custom-username) 1.2.0 or newer: names typed there win, and there is one tag per name.

## 1.0.0 (2026-12-27)

First version: copy the look of a profile, choose the parts, and reset.
