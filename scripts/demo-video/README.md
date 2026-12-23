# README pictures and demo

`art.html` draws the pictures: open it with `#hero`, `#ways` or one of the demo scenes, `#s0` to `#s5`.
The demo is a recording of the real iOS app in the simulator, with made-up money, placed inside those scenes.
You need a Mac with Google Chrome, Node 22 or later and Xcode.

```bash
cd scripts/demo-video
node shot.mjs art.html 1600 820 1 ../../docs/lampo-hero.png:#hero
node shot.mjs art.html 1600 900 1 ../../docs/nwc-lnc.png:#ways
```

For the demo, record the simulator with `xcrun simctl io booted recordVideo film.mov`, then:

```bash
mkdir -p /tmp/scenes
node shot.mjs art.html 1600 1000 1 $(for i in 0 1 2 3 4 5; do echo "/tmp/scenes/s$i.png:#s$i"; done)
swiftc -O compose.swift -o /tmp/compose
/tmp/compose film.mov marks.json touches.json /tmp/scenes ../../docs/lampo-demo.mp4 ../../docs/lampo-demo.gif
```

`marks.json` lists when each scene and tap starts, `[{"name": "scene0", "t": 0}, …, {"name": "end", "t": 39}]`.
`touches.json` says where each tap falls on the screen, from 0 to 1: `{"balance": [0.5, 0.497]}`.
