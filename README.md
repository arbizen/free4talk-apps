# Free4Talk Apps

External apps for [Free4Talk](https://www.free4talk.com) rooms, built on the
[Free4Talk External App protocol](https://github.com/daoquangphuong/app-store).

## Spin the Wheel (`spin-wheel/`)

A shared spinning wheel everyone in the room sees land on the same result.

- **Custom mode** – add your own options or load a preset (topics, truth or dare, yes/no, dice…).
- **People mode** – everyone with the app open goes on the wheel; pick who speaks next and take winners off as you go.
- Anyone can spin, or the host can lock it so only they control the wheel.
- Late joiners get the current wheel; sound mutes automatically when the app is minimized.
- No accounts, no tracking, no ads. Saved lists stay in your own browser (`localStorage`).

### How it works

The participant who opens the app (`OWNER`) holds the wheel state. Guests send
requests (`ACT`) to the owner; the owner applies them and broadcasts `STATE` over
TCP. Only the owner picks spin results, and every client animates to the same
final rotation.

## Local testing

```sh
node dev/server.js
# open http://localhost:3456/dev/harness.html
```

The harness fakes Free4Talk with four participants (open/close/minimize each),
relays messages, and stubs the profile name/avatar iframe.

To test inside Free4Talk, open a room with `?app-store-dev=true`, choose
**App Store → Add New App**, and use the GitHub Pages URL of `spin-wheel/`.
