# Tedious (node implementation of TDS)
[![NPM version](https://badge.fury.io/js/tedious.svg)](http://badge.fury.io/js/tedious) [![Build Status](https://ci.appveyor.com/api/projects/status/ike3p58hljpyffrl?svg=true)](https://ci.appveyor.com/project/tediousjs/tedious) [![Code Coverage](https://codecov.io/gh/tediousjs/tedious/badge.svg)](https://codecov.io/gh/tediousjs/tedious)

Tedious is a pure-Javascript implementation of the [TDS protocol](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-tds),
which is used to interact with instances of Microsoft's SQL Server. It is intended to be a fairly slim implementation of the protocol, with not too much additional functionality.

See the [changelog](https://github.com/tediousjs/tedious/releases) for version history.

### Supported TDS versions

- TDS 8.0 (SQL Server 2022 and later; requires `options.encrypt: 'strict'`)
- TDS 7.4 (SQL Server 2012/2014/2016/2017/2019/2022/2025)
- TDS 7.3.B (SQL Server 2008 R2)
- TDS 7.3.A (SQL Server 2008)
- TDS 7.2 (SQL Server 2005)
- TDS 7.1 (SQL Server 2000) - *deprecated, support will be removed in a future version*

## Installation

Tedious requires [Node.js 22 or later](https://nodejs.org/). Install the package with:

```sh
npm install tedious
```

## Getting started

Platform-specific guides are available for:

- [Node.js SQL Server Guide](https://learn.microsoft.com/en-us/sql/connect/node-js/node-js-driver-for-sql-server)
- [Node.js + macOS](https://learn.microsoft.com/en-us/sql/connect/node-js/step-1-configure-development-environment-for-node-js-development#macos)
- [Node.js + Red Hat Enterprise Linux](https://learn.microsoft.com/en-us/sql/linux/install-upgrade/quickstart-install-red-hat)
- [Node.js + SUSE Linux Enterprise Server](https://learn.microsoft.com/en-us/sql/linux/install-upgrade/quickstart-install-suse)
- [Node.js + Ubuntu](https://learn.microsoft.com/en-us/sql/connect/node-js/step-1-configure-development-environment-for-node-js-development#ubuntu-linux)
- [Node.js + Windows](https://learn.microsoft.com/en-us/sql/connect/node-js/step-1-configure-development-environment-for-node-js-development#windows)

Create a connection using your SQL Server host and credentials, then execute a
request. This example reads credentials from environment variables; set them
before running the script.

```js
const { Connection, Request } = require('tedious');

const connection = new Connection({
  server: process.env.DB_SERVER,
  authentication: {
    type: 'default',
    options: {
      userName: process.env.DB_USER,
      password: process.env.DB_PASSWORD
    }
  },
  options: {
    database: process.env.DB_DATABASE
  }
});

connection.on('error', (error) => {
  console.error('Connection error:', error);
});

connection.connect((error) => {
  if (error) {
    console.error('Connection failed:', error);
    return;
  }

  const request = new Request('SELECT 1 AS value', (error) => {
    if (error) {
      console.error('Query failed:', error);
    }
    connection.close();
  });

  request.on('row', (columns) => {
    console.log(columns[0].value);
  });

  connection.execSql(request);
});
```

Encryption and server certificate validation are enabled by default. Local or
Docker SQL Server instances often use self-signed certificates; for development
only, set `trustServerCertificate: true` in `options` to bypass certificate validation.

For TDS 8.0 with SQL Server 2022 or later, set `encrypt: 'strict'` in `options`;
leave `tdsVersion` at its default. Strict encryption requires a
valid server certificate; `trustServerCertificate` does not bypass certificate
validation in this mode. See the
[API documentation](https://tediousjs.github.io/tedious/) and
[examples](https://github.com/tediousjs/tedious/tree/master/examples) for more options and usage patterns.

<a name="documentation"></a>
## Documentation
More documentation and code samples are available at [tediousjs.github.io/tedious/](https://tediousjs.github.io/tedious/)

### Date and time values

By default, SQL Server date and time values are represented with JavaScript
`Date` objects, and the `useUTC` connection option controls whether they are
interpreted in UTC or local time.

Set the `useTemporal` connection option to `true` to use
[`Temporal`](https://tc39.es/proposal-temporal/docs/) objects instead:

```js
const connection = new Connection({
  server: 'localhost',
  options: { useTemporal: true }
});
```

| SQL Server type | Temporal type |
| --- | --- |
| `date` | `Temporal.PlainDate` |
| `time(n)` | `Temporal.PlainTime` |
| `datetime2(n)`, `datetime`, `smalldatetime` | `Temporal.PlainDateTime` |
| `datetimeoffset(n)` | `Temporal.ZonedDateTime` with a fixed-offset time zone |

With `useTemporal` enabled, values round-trip without passing through
JavaScript `Date`. Parameters for `time`, `datetime2`, and `datetimeoffset`
are rejected if their fractional precision exceeds the declared scale (0 to
7). `datetimeoffset` values keep their stored offset. On execution,
`undefined` date and time parameter values are sent as `NULL` in either mode.

`datetime` parameters are rounded to the nearest 1/300-second tick. Results
represent each stored tick to the nearest 100 nanoseconds, so they can be
bound as `datetime2(7)` without first rounding to milliseconds.
`smalldatetime` parameters are rounded to `datetime` ticks first, then to the
nearest minute. Both types reject values that fall outside the target range
after rounding. `sql_variant` results holding a date or time value also expose
the stored type and scale as `metadata.variantMetadata`.

Tedious uses `globalThis.Temporal` and does not bundle an implementation. On
Node.js versions without built-in `Temporal` (including Node.js 22 through 25),
load a polyfill such as
[`temporal-polyfill`](https://www.npmjs.com/package/temporal-polyfill) before
using date and time parameters or reading date and time results:

```js
import 'temporal-polyfill/global';
```

If a result containing a date or time value is decoded without
`globalThis.Temporal`, parsing fails and Tedious closes the connection because
the TDS response cannot safely be resumed.

Compared with the default behaviour, enabling `useTemporal` also means:

* JavaScript `Date` objects are not accepted for date and time parameters, and
  results do not have a `nanosecondsDelta` property.
* The default scale for `time`, `datetime2`, and `datetimeoffset` is 7, even
  for `NULL` parameters.
* The `useUTC` option has no effect. `datetimeoffset` values carry their own
  offset, and the other types have no time zone. Setting it emits a
  `TEDIOUS_DEP_USE_UTC` deprecation warning.
* All date and time parameters, including `datetime` and `smalldatetime`,
  require TDS 7.3.A or later.
* Always Encrypted is not supported for Temporal values. Table-valued
  parameters and bulk load do not support date and time columns yet.

Preserving `datetimeoffset` offsets requires `useTemporal`, not `useUTC`; the TDS 7.3.A minimum applies to Temporal parameters, not result decoding.

Temporal is planned to become the default in the next major version, at which
point the `useTemporal` and `useUTC` options will be removed.

### Authentication deprecation

`azure-active-directory-password` authentication is deprecated and will be removed in a future version.
Use `token-credential` authentication with a suitable credential from [`@azure/identity`](https://www.npmjs.com/package/@azure/identity) instead.

<a name="name"></a>
## Name
_Tedious_ is simply derived from a fast, slightly garbled, pronunciation of the letters T, D and S.

<a name="contributing"></a>
## Contributing
We welcome contributions from the community. Feel free to check out the code and submit pull requests.
See the [contributing guide](CONTRIBUTING.md) to get started.

## Security
Please report security vulnerabilities privately. See our [security policy](SECURITY.md) for reporting instructions.

<a name="license"></a>
## License

Copyright (c) 2010-2026 Mike D Pilsbury

The MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
