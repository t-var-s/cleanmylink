# Resolver contract fixtures

One JSON file per case of the Clean My Link resolver contract, version 1. The client's `test/resolver.test.js` plays every file through `src/resolver.js`; the resolver repository plays the same files through its `handle()` with a fake upstream. The fixtures are the contract.

Shape:

```json
{
  "name": "listed-plain-301",
  "note": "free text for the reader",
  "request": { "url": "https://bit.ly/3abc" },
  "upstream": [ { "url": "…", "status": 301, "headers": { "location": "…" }, "body": "" } ],
  "response": { "status": 200, "body": { "version": 1, "url": "…", "expanded": true, "hops": [], "meta": {} } }
}
```

- `request.url` is the value of the `url` query parameter. `null` means no `url` parameter: the manifest request.
- `request.token` and `request.method` appear only on the error cases that need them. The client always sends `GET` with the token it was given.
- `upstream` is the recorded chain the fake upstream serves, keyed by URL. The client ignores it. `delayMs` on an entry tells the fake upstream to wait before answering.
- `response` is what the resolver answers. The client reads `status` and `body` and nothing else.
- `note` is for the reader. Everything else in a file is part of the contract.
