import { Connection, ISOLATION_LEVEL, TYPES } from '../../src/tedious';
import { assert } from 'chai';
import { type SecureContextOptions } from 'tls';

describe('Tedious', function() {

  it('should export TYPES', function() {
    assert.ok(TYPES);
    assert.ok(TYPES.VarChar);
  });

  it('should export ISOLATION_LEVEL', function() {
    assert.ok(ISOLATION_LEVEL);
    assert.ok(ISOLATION_LEVEL.READ_UNCOMMITTED);
  });

  it('should export Connection', function() {
    assert.ok(Connection);
  });

  it('should not modify the passed config object', function() {
    const config = {
      server: 'localhost',
      userName: 'sa',
      password: 'sapwd',
      options: {
        encrypt: false as const,
        port: 1234,
        cryptoCredentialsDetails: {
          ciphers: 'DEFAULT'
        }
      }
    };

    const connection = new Connection(config);

    assert.notStrictEqual(connection.config, config as any);
    assert.notStrictEqual(connection.config.options, config.options as any);

    // Test that we did not do a deep copy of the cryptoCredentialsDetails,
    // as we never modify that value inside tedious.
    assert.strictEqual(
      connection.config.options.cryptoCredentialsDetails,
      config.options.cryptoCredentialsDetails
    );
  });

  describe('TLS configuration', function() {
    const incompatibleOptions: SecureContextOptions[] = [
      { minVersion: 'TLSv1.3' },
      { maxVersion: 'TLSv1.3' },
      { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' },
      { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3' },
      { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.2' }
    ];

    for (const cryptoCredentialsDetails of incompatibleOptions) {
      for (const encrypt of [undefined, true] as const) {
        it(`rejects ${JSON.stringify(cryptoCredentialsDetails)} with encrypt=${encrypt}`, function() {
          const option = cryptoCredentialsDetails.minVersion === 'TLSv1.3' ? 'minVersion' : 'maxVersion';
          assert.throws(() => new Connection({
            server: 'localhost',
            options: { ...(encrypt === undefined ? {} : { encrypt }), cryptoCredentialsDetails }
          }), TypeError, `The "config.options.cryptoCredentialsDetails.${option}" property cannot be 'TLSv1.3' with "config.options.encrypt" set to true. Legacy TDS encryption supports TLS 1.2 or earlier; use "config.options.encrypt: 'strict'" for TLS 1.3.`);
        });
      }
    }

    for (const version of ['TLSv1', 'TLSv1.1', 'TLSv1.2'] as const) {
      it(`preserves explicit legacy ${version} bounds`, function() {
        const cryptoCredentialsDetails = Object.freeze({ minVersion: version, maxVersion: version });
        const connection = new Connection({
          server: 'localhost',
          options: { encrypt: true, cryptoCredentialsDetails }
        });
        assert.strictEqual(connection.secureContextOptions.minVersion, version);
        assert.strictEqual(connection.secureContextOptions.maxVersion, version);
      });
    }

    for (const encrypt of ['strict', false] as const) {
      for (const cryptoCredentialsDetails of incompatibleOptions.slice(0, 4)) {
        it(`does not reject ${JSON.stringify(cryptoCredentialsDetails)} with encrypt=${encrypt}`, function() {
          const connection = new Connection({
            server: 'localhost',
            options: { encrypt, cryptoCredentialsDetails }
          });
          assert.strictEqual(connection.secureContextOptions.minVersion, cryptoCredentialsDetails.minVersion);
          assert.strictEqual(connection.secureContextOptions.maxVersion, cryptoCredentialsDetails.maxVersion);
        });
      }
    }
  });
});
