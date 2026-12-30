# @validemail/client

The official TypeScript client for the [ValidEmail](https://validemail.net) email verification API. It checks whether an email address can receive mail, without sending an email to it.

- No dependencies
- Written in TypeScript
- Waits for slow mail servers and rate limits for you

## Install

Deno:

```bash
deno add jsr:@validemail/client
```

Node.js 18 or newer:

```bash
npx jsr add @validemail/client
```

The same client is on npm as [@validemail/client](https://www.npmjs.com/package/@validemail/client).

## Use

Create an account at [validemail.net](https://validemail.net) and copy your API key. New accounts get 10 free credits.

```ts
import { ValidEmail } from '@validemail/client';

const client = new ValidEmail(process.env.VALIDEMAIL_API_KEY!);

const result = await client.verify('someone@example.com');

if (result.State === 'Not Deliverable' || result.State === 'INVALID EMAIL FORMAT') {
  // The address cannot receive mail. Ask for another one.
} else if (result.IsValid && result.Score >= 80) {
  // Safe to send.
} else {
  // Not certain: no final answer yet, or a lower score, for example because
  // the domain accepts every address. Do not treat it as a bad address.
}
```

Use it on your server only. In a browser or an app, anyone could read your API key. In Deno, run it with `--allow-net=api.validemail.net --allow-env=VALIDEMAIL_API_KEY`.

## Result

`verify` returns the API's answer as it is:

```tson
{
  "IsValid": true,
  "Score": 95,
  "Email": "someone@example.com",
  "State": "Deliverable",
  "Reason": "ACCEPTED EMAIL",
  "Domain": "example.com",
  "Free": false,
  "Role": false,
  "Disposable": false,
  "AcceptAll": false,
  "Tag": false,
  "MXRecord": "mx.example.com.",
  "RetryAfterSeconds": null,
  "EmailAdditionalInfo": []
}
```

`State` is one of:

- `Deliverable`: the address can receive mail.
- `Not Deliverable`: the address cannot receive mail.
- `Unknown`: the mail server has not given a final answer.
- `INVALID EMAIL FORMAT`: the text is not an email address.

Every field is explained in the [API documentation](https://validemail.net/Knowledge/Api).

## Waiting

Some mail servers do not answer at once. `verify` then waits and asks again, for up to 150 seconds in total. Asking again does not use another credit.

On a sign-up form, you may not want to wait. Set the wait to 0, and accept an `Unknown` address:

```ts
const result = await client.verify(email, { maxWaitSeconds: 0 });
```

A single request can still take about 10 seconds. You can also pass an `AbortSignal` as `signal`.

## Credits

One check costs 1 credit. Reading your balance is free:

```ts
const credits = await client.getBalance();
```

## Errors

Failed requests throw a `ValidEmailError` with a `code`:

| Code | Meaning |
|---|---|
| `invalid_api_key` | The API key is not valid |
| `no_credits` | No credits left. `error.buyUrl` holds the checkout link |
| `account_inactive` | The account is not active |
| `rate_limited` | Too many requests, and the allowed wait is over |
| `timeout` | No answer within `timeoutMs` (60 seconds by default) |
| `network_error` | ValidEmail could not be reached |
| `api_error` | Any other answer. See `error.status` and `error.details` |

```ts
import { ValidEmail, ValidEmailError } from '@validemail/client';

try {
  await client.verify(email);
} catch (error) {
  if (error instanceof ValidEmailError && error.code === 'no_credits') {
    console.error('Buy credits:', error.buyUrl);
  } else {
    throw error;
  }
}
```

Error messages never contain your API key.

## Options

```ts
const client = new ValidEmail(apiKey, {
  maxWaitSeconds: 150, // longest total wait per call; 0 never waits
  timeoutMs: 60000, // time limit for one request
});
```

## Support

info@validemail.net

## License

MIT
