# Translate Assist

A translation assistant for [Even Realities](https://evenrealities.com) G1 smart glasses. Built on the EvenHub SDK, it listens to spoken language around you and shows a live translation on the glasses' monochrome display — no phone in your hand, no screen glances mid-conversation.

## Features

- **Live speech translation** — captures nearby speech and renders translated text on the G1 display
- **Tap to translate** — cycle languages and toggle translation with the glasses' touch pad
- **Onboarding flow** — first-run setup guides language pair selection directly on-device
- **Lightweight and offline-friendly UI** — monochrome, low-power rendering tuned for the G1's display

## Getting started

Requirements:

- Node.js 20+
- An Even Realities G1 (or the EvenHub simulator)

```bash
cd app
npm install
npm run dev        # run in the EvenHub simulator
npm test           # run unit tests (vitest)
npm run build      # production build
npm run pack       # build + pack a .ehpk for sideloading to glasses
```

## Project layout

```
app/
  src/
    phone/    # touch-pad input handling, onboarding, display styles
    config.ts # app configuration
    main.ts   # entrypoint
```

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and conventions.

## License

[MIT](LICENSE) © Darshan Aswathappa
