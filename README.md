<p align="center">
  <img src="docs/lampo-hero.png" alt="Lampo on an iPhone and on an Android phone. Pay with your own Lightning node, from your pocket." width="860">
</p>

<p align="center">
  <a href="#install-on-android"><b>Install on Android</b></a> ·
  <a href="#install-on-iphone"><b>Install on iPhone</b></a> ·
  <a href="#nwc-or-lnc">NWC or LNC?</a> ·
  <a href="#connect-it">Connect it</a> ·
  <a href="#security">Security</a>
</p>

Lampo ("lightning" in Italian) is a small remote for your own Lightning node. It shows your
balance and recent payments, sends and receives. No open ports, no VPN, no account with us.

It is **not a node manager**: for channels and everything else, use your node's own tools.

> **Beta.** Lampo is a personal project that does this one job. Use it with amounts you are
> comfortable with. The interface is in Italian for now.

<p align="center">
  <a href="docs/lampo-demo.mp4"><img src="docs/lampo-demo.gif" alt="The app in use: pay an invoice over NWC, look at the history, show the Lightning Address QR, switch to LNC with Face ID and send a larger payment" width="800"></a>
  <br><sub>The real iOS app, running on made-up money. <a href="docs/lampo-demo.mp4">Sharper video (MP4)</a>.</sub>
</p>

## NWC or LNC?

Lampo reaches your node in two ways. Each one is a separate profile, and the switch at the top
of the home screen moves between them. You can use both, or just one.

<p align="center">
  <img src="docs/nwc-lnc.png" alt="NWC: Lampo sends encrypted messages through a Nostr relay to a wallet service such as Alby Hub, which checks the limit and pays. LNC: Lampo opens an encrypted tunnel through a mailbox server to your LND node, reached through Lightning Terminal." width="860">
</p>

| | NWC | LNC |
| --- | --- | --- |
| **Stands for** | [Nostr Wallet Connect](https://nwc.dev) | [Lightning Node Connect](https://docs.lightning.engineering/lightning-network-tools/lightning-terminal/lightning-node-connect) |
| **Use it for** | Coffee, groceries, zaps: every day | Larger amounts, or when the wallet service is down |
| **You need** | A wallet service that speaks NWC, such as [Alby Hub](https://albyhub.com) | An LND node with Lightning Terminal (`litd`) |
| **Connects in** | An instant | A few seconds |
| **Spending limit** | The budget you set in the service | None, beyond the session's permissions |
| **Route and fees** | Chosen by the service | Chosen by your node: no fee cap, up to 128 parts, up to 5 minutes for large payments |
| **To cut it off** | Delete the connection in the service | Revoke the session in Lightning Terminal |

**Not sure?** Start with NWC and a small budget. Add LNC when you need to move more than that.

## Connect it

**NWC**, with Alby Hub as the example:

1. In Alby Hub, open **Connections** and add one for Lampo.
2. Set a budget, and allow: *send payments*, *read your balance*, *read transaction history*,
   *create invoices*, *lookup status of invoices*.
3. In Lampo, choose the bolt on the switch. Scan the QR, or paste the `nostr+walletconnect://` code.

**LNC**, with Lightning Terminal:

1. Create a Lightning Node Connect session. Pick **Custom** and allow only what Lampo needs:
   read balance and activity, create invoices, send payments.
2. In Lampo, choose the node on the switch. Scan the QR, or paste the 10-word pairing phrase.

From then on Lampo opens on the last profile you used. Opening it and moving to a connected
profile both ask for Face ID, fingerprint or your phone passcode.

## What it does

- **Pay** an invoice, a Lightning Address (`name@domain`) or an LNURL, scanned or pasted. On LNC,
  **Pagamento grosso** gives your node up to 5 minutes to find a route.
- **Receive** with a QR for the amount you type. On Android you can type it in sats or euros: tap it to switch.
- **Your Lightning Address as a QR**, if your NWC connection includes one: people can pay you
  without a new invoice every time. On iPhone you can also keep any QR image of your own there.
- **History** of recent payments, read from your node or wallet each time and never stored on the phone.
- **Balance** in sats or euros, or hidden: tap it to change. Pull down to refresh.
- **No blind retries.** If the connection drops halfway through a payment, Lampo asks your node
  or wallet how it ended before it lets you try again.
- **Android only:** optional alerts when a payment arrives over NWC, and `lightning:` links that
  open straight in Lampo.

To disconnect a profile, press and hold the switch on iPhone, or tap **Collegato** on Android.

## Install on Android

Android 11 or later. Download the APK, open it and allow the install when asked:

- [**Lampo for Android**](https://github.com/Ramen-coding/lampo/releases/latest/download/Lampo-android-arm64.apk) (arm64, almost every phone)
- [Older 32-bit phones](https://github.com/Ramen-coding/lampo/releases/latest/download/Lampo-android-armv7.apk) (armv7)

Lampo is not on Google Play, so Play Protect may warn you.

**Coming from 0.4 or earlier?** This is a new, native app and a quarter of the size. It installs next
to the old one: connect it, check that it works, then uninstall the old one. For Android 7 to 10 there is no
ready-made APK any more, but you can build the old app from [its source](https://github.com/Ramen-coding/lampo/tree/v0.4.0-beta).

## Install on iPhone

iOS 15.1 or later. Lampo is not on the App Store, and Apple only runs apps signed for your own
device. There are two ways to do that, and a free Apple ID is enough for both.

**Without a Mac project: AltStore or SideStore.** They sign the ready-made file with your Apple ID.

1. Install [AltStore Classic](https://altstore.io) or [SideStore](https://sidestore.io).
2. Under **Sources**, add this address, then install Lampo from it:

   ```
   https://raw.githubusercontent.com/Ramen-coding/lampo/main/altstore.json
   ```

Or download the [unsigned IPA](https://github.com/Ramen-coding/lampo/releases/latest/download/Lampo-ios-unsigned.ipa)
and open it with the tool you prefer.

**With a Mac: Xcode.** [Build it yourself](#build-it-yourself) and run it on your iPhone.

With a free Apple ID the signature lasts **7 days**. AltStore and SideStore can renew it for you; with
Xcode, press Run again. Your connections stay on the phone.

## Security

- **Nobody in the middle can read your payments.** Nostr relays and the LNC mailbox server only
  pass on encrypted data.
- **Keys stay on the phone**, in the iOS Keychain or encrypted with a key held by the Android Keystore.
- **An NWC code is like a password:** whoever has it can spend up to its budget. Lampo clears it from the
  clipboard after you paste it. Disconnecting in Lampo does not revoke it: delete it in your service too.
- **The LNC pairing phrase works once.** After that, Lampo uses keys created on the phone.
- **On LNC, fees have no cap**, so that payments go through. Check the fee shown after each one.
- Lightning Addresses and LNURLs are only contacted over https. The euro price comes from mempool.space,
  and the request never contains your balance.

## Build it yourself

**Android**, in [`android-native`](android-native): Kotlin and Jetpack Compose. You need JDK 17 and the Android SDK.

```bash
cd android-native
./fetch-lnc.sh
./gradlew testDebugUnitTest assembleRelease
```

The script downloads the official LNC engine from Lightning Labs and checks its fingerprint.

**iOS**, in the main folder: React Native. You need Node 22 or later, Xcode 26 or later and CocoaPods.

```bash
npm install
cd ios && pod install
```

Open `ios/TelecomandoLnc.xcworkspace` in Xcode. Under *Signing & Capabilities*, pick your own team and
change the bundle identifier, then run it on your iPhone. Buttons and bars use the system Liquid Glass
on iOS 26 or later.

The `android` folder holds the first Android app, also in React Native, released up to 0.4.

The LNC side of both apps uses Lightning Labs' own
[Lightning Node Connect](https://github.com/lightninglabs/lightning-node-connect) library.

[MIT License](LICENSE)
