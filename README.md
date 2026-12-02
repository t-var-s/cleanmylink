# Clean My Link

Clean My Link is a small mobile-first web app and installable PWA that cleans URLs you're copy-pasting.

You can use my hosted frontend at: https://cleanmylink.viewfromtheweb.com/

<img width="1419" height="2796" alt="IMG_8909-portrait" src="https://github.com/user-attachments/assets/c4c3faa6-8d3f-4391-8e0a-3181e176ad82" />

Details on what the app does can be read in references/specifications.md

Technical decisions are recorded in references/implementations.md

Relevant tests are described in references/tests.yaml

## Link resolver

The app cleans links offline and needs no server. Two things cannot be done in a browser: expanding short links such as `t.co` and `bit.ly`, and reading a page's title for the history list. For those the app can use a link resolver, an optional service you run yourself and paste into the app's settings.

- [`resolver/`](resolver/README.md) is a resolver you can deploy to your own Cloudflare account, on the free plan. Its README has the steps.
- [`contract/`](contract/README.md) is what the app expects from a resolver, with test fixtures, for anyone who would rather build their own.

There is no public resolver. If you want one, you can run your own and it only answers to your token. A personal address syncs recent links cleaned while that address is active. The resolver shows those links on your other devices for up to 72 hours. A second token, if you set one, gives a few people you trust an address that expands links and keeps nothing.

<img width="1419" height="2796" alt="IMG_8910-portrait" src="https://github.com/user-attachments/assets/ddb09926-b256-4149-82cc-f19fc960b1be" />

## Local development

Use Node.js 26 and npm. From the repository root, run:

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173/). Run `npm test` to test and build the frontend.

The optional resolver has its own dependencies. Run `npm ci --prefix resolver` to install them and `npm run test:resolver` to run its tests. See the [resolver README](resolver/README.md#development) for local Worker setup.

## License

The app code is licensed under [MIT](LICENSE).

The bundled fonts are licensed under the SIL Open Font License 1.1. See the notices for [Archivo Black](public/assets/licenses/ArchivoBlack-OFL.txt) and [Space Mono](public/assets/licenses/SpaceMono-OFL.txt).
