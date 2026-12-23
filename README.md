# ⚡ Lampo

**A simple remote for paying with your own Lightning node, on the go.**

Lampo ("lightning" in Italian) is a small, light app that connects your phone to your LND
node through [Lightning Node Connect](https://docs.lightning.engineering/lightning-network-tools/lightning-terminal/lightning-node-connect)
(LNC). No open ports, no Tor, no VPN, no custodian. For everyday payments it can also use a
[Nostr Wallet Connect](https://nwc.dev) (NWC) wallet such as Alby Hub, one tap away.

It is **not a node manager**. It shows your balance and recent payments, sends and receives.
For channels and everything else, use your node's own tools.

<p align="center">
  <a href="docs/lampo-demo.mp4"><img src="docs/lampo-demo.gif" alt="Lampo demo: pair with a QR, check and hide the balance, pull to refresh, show your QR, pay a QR invoice, receive, unlock with Face ID" width="800"></a>
  <br><sub>Pair, balance, your QR, pay, receive, Face ID in 50 seconds. <a href="docs/lampo-demo.mp4">Full-quality video (MP4)</a>.</sub>
</p>

> **Beta.** Lampo is a personal project that does this one job. It doesn't aim to be the
> reference app for anything. Use it with amounts you are comfortable with.

## Download

| Platform | How |
| --- | --- |
| Android 7.0+ | [**Download the APK**](https://github.com/Ramen-coding/lampo/releases/latest/download/Lampo-android-arm64.apk) (arm64, most phones). Older 32-bit phones: [armv7 APK](https://github.com/Ramen-coding/lampo/releases/latest/download/Lampo-android-armv7.apk). |
| iOS 15.1+ | No store build yet: [build it with Xcode](#build-it-yourself). |

On Android, open the APK and allow the install when asked. The beta is signed with a test
key, so Play Protect may warn you.

## Use it

1. In Lightning Terminal, create an LNC session. Pick **Custom** and allow only what Lampo
   needs: read balance and activity, create invoices, send payments.
2. Open Lampo and scan the session QR, or paste the 10-word pairing phrase.
3. Done. From now on the app opens with Face ID, fingerprint or your phone passcode.

- **Pay:** tap **Invia**, then scan a QR with the camera or paste an invoice, a Lightning
  Address (`name@domain`) or an LNURL. For large amounts on LNC, turn on **Pagamento grosso** to
  give the node up to 5 minutes to find a route.
- **Receive:** type an amount and show the QR.
- **Your QR:** the round QR button keeps an image of your choice (for example the QR of
  your Lightning Address). The first tap picks it from the gallery; after that it opens in
  a bubble that grows out of the button. If your NWC connection includes a Lightning Address,
  its QR is there from the start: people can pay you without a new invoice every time.
- **Balance:** tap it to switch between sats and euros. Pull the home screen down to
  refresh it: if the node does not answer, Lampo reconnects on the spot.
- **History:** the clock button at the top lists recent payments, sent and received, and
  marks the ones that failed or are still in progress. It is read from your node or wallet
  each time; nothing is stored on the phone.

The interface is in Italian for now.

### Two profiles: LNC and NWC

The switch at the top right of the home screen moves between two independent profiles:

- **Node icon, LNC:** your node, directly. No fee cap, good for larger payments.
- **Bolt icon, NWC:** a wallet service connected over Nostr. It connects almost instantly.
  In your service (for example Alby Hub) create a connection for Lampo, then scan its QR or
  paste the `nostr+walletconnect://` code. Allow reading the balance and the transaction
  history, creating and looking up invoices and sending payments, and set a spending limit you
  are comfortable with.

Lampo reopens on the last profile you used. Opening the app and switching to a connected
profile both ask for Face ID, fingerprint or passcode. Press and hold the switch to disconnect
the current profile.

## Security

- The link to your node is end-to-end encrypted. The mailbox server in the middle only
  relays ciphertext.
- The pairing phrase is used once. After that the app uses keys kept in the iOS Keychain or
  Android encrypted storage.
- An NWC code is like a password: whoever has it can spend up to the limit set in your service.
  Lampo keeps it in the same encrypted storage and clears it from the clipboard after pasting.
  Disconnecting in Lampo does not revoke it: delete the connection in your service too.
- On LNC, fees are uncapped and payments can split into up to 128 parts, so they go through.
  On NWC the service decides routes and fees. Check the fee shown after each payment.
- LNURL and Lightning Addresses are only contacted over https.

## Build it yourself

You need Node ≥ 22.

```bash
npm install
```

**iOS** (Xcode and CocoaPods):

```bash
cd ios && pod install && cd ..
```

Then open `ios/TelecomandoLnc.xcworkspace` in Xcode. Under *Signing & Capabilities*, pick
your own team and change the bundle identifier, then run it on your iPhone.

The bar, pills and buttons use the system Liquid Glass on iOS 26 or later (build with
Xcode 26 or later). On older iPhones and on Android they are drawn as translucent surfaces.

**Android** (JDK 17 and the Android SDK):

```bash
npx react-native run-android
```

Built with React Native on [`@lightninglabs/lnc-rn`](https://github.com/lightninglabs/lnc-rn).

[MIT License](LICENSE).
