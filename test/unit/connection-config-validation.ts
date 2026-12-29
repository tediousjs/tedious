import { Connection, ApplicationId } from '../../src/tedious';
import { assert } from 'chai';

function ensureConnectionIsClosed(connection: Connection, callback: () => void) {
  if (connection.closed) {
    process.nextTick(callback);
    return;
  }

  connection.on('end', callback);
  connection.close();
}

describe('Connection configuration validation', function() {
  let config: any;

  beforeEach(function() {
    config = {};
    config.options = { encrypt: false };
    config.server = 'localhost';
  });

  it('defaults the application ID to Unknown', function() {
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.applicationId, ApplicationId.Unknown);
    ensureConnectionIsClosed(connection, () => {});
  });

  for (const id of [0, 1, ApplicationId.Sequelize, 0xC123, 0xFFFF]) {
    it(`accepts application ID ${id}`, function() {
      config.options.applicationId = id;
      const connection = new Connection(config);
      assert.strictEqual(connection.config.options.applicationId, id);
      ensureConnectionIsClosed(connection, () => {});
    });
  }

  for (const id of [null, 'C000', true, {}, 1n]) {
    it(`rejects an application ID of type ${typeof id}`, function() {
      config.options.applicationId = id;
      assert.throws(() => new Connection(config), TypeError,
                    'The "config.options.applicationId" property must be of type number.');
    });
  }

  for (const id of [NaN, Infinity, -Infinity, -1, 0x10000, 1.5]) {
    it(`rejects invalid application ID ${id}`, function() {
      config.options.applicationId = id;
      assert.throws(() => new Connection(config), RangeError,
                    'The "config.options.applicationId" property must be an integer between 0 and 65535.');
    });
  }

  it('default transient retry interval', function() {
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.connectionRetryInterval, 500);
    ensureConnectionIsClosed(connection, () => {});
  });

  it('good transient retry interval', function() {
    const goodRetryInterval = 75;
    config.options.connectionRetryInterval = goodRetryInterval;
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.connectionRetryInterval, goodRetryInterval);
    ensureConnectionIsClosed(connection, () => {});
  });

  it('bad transient retry interval', function() {
    const zeroRetryInterval = 0;
    config.options.connectionRetryInterval = zeroRetryInterval;
    assert.throws(() => {
      new Connection(config);
    });

    const negativeRetryInterval = -25;
    config.options.connectionRetryInterval = negativeRetryInterval;
    assert.throws(() => {
      new Connection(config);
    });
  });

  it('default max transient retries', function() {
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.maxRetriesOnTransientErrors, 3);
    ensureConnectionIsClosed(connection, () => {});
  });

  it('good max transient retries', function() {
    const zeroMaxRetries = 0;
    config.options.maxRetriesOnTransientErrors = zeroMaxRetries;
    const firstConnection = new Connection(config);
    assert.strictEqual(firstConnection.config.options.maxRetriesOnTransientErrors, zeroMaxRetries);

    const nonZeroMaxRetries = 5;
    config.options.maxRetriesOnTransientErrors = nonZeroMaxRetries;
    const secondConnection = new Connection(config);
    assert.strictEqual(secondConnection.config.options.maxRetriesOnTransientErrors, nonZeroMaxRetries);

    ensureConnectionIsClosed(firstConnection, () => {
      ensureConnectionIsClosed(secondConnection, () => {});
    });
  });

  it('bad max transient retries', function() {
    const negativeMaxRetries = -5;
    config.options.maxRetriesOnTransientErrors = negativeMaxRetries;
    assert.throws(() => {
      new Connection(config);
    });
  });

  it('bad azure ad authentication method', function() {
    const authenticationMethod = 'abc';
    config.authentication = authenticationMethod;
    assert.throws(() => {
      new Connection(config);
    });
  });

  it('bad tds version for with azure ad', function() {
    const authenticationMethod = 'activedirectorypassword';
    config.authentication = authenticationMethod;
    config.options.tdsVersion = '7_2';
    assert.throws(() => {
      new Connection(config);
    });
  });

  it('bad encrypt value type', function() {
    const numberEncrypt = 0;
    config.options.encrypt = numberEncrypt;
    assert.throws(() => {
      new Connection(config);
    });
  });

  it('bad encrypt string', function() {
    config.options.encrypt = 'false';
    assert.throws(() => {
      new Connection(config);
    });
  });

  it('good false encrypt value', function() {
    config.options.encrypt = false;
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.encrypt, false);
    ensureConnectionIsClosed(connection, () => {});
  });

  it('good true encrypt value', function() {
    config.options.encrypt = true;
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.encrypt, true);
    ensureConnectionIsClosed(connection, () => {});
  });

  it('good strict encrypt value', function() {
    config.options.encrypt = 'strict';
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.encrypt, 'strict');
    ensureConnectionIsClosed(connection, () => {});
  });

  it('vectorTypeSupport', function() {
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.vectorTypeSupport, 'off');
    ensureConnectionIsClosed(connection, () => {});

    for (const value of ['off', 'v1', 'v2']) {
      config.options.vectorTypeSupport = value;
      const configured = new Connection(config);
      assert.strictEqual(configured.config.options.vectorTypeSupport, value);
      ensureConnectionIsClosed(configured, () => {});
    }

    config.options.vectorTypeSupport = 'v3';
    assert.throws(() => {
      new Connection(config);
    }, TypeError, 'The "config.options.vectorTypeSupport" property must be one of \'off\', \'v1\' or \'v2\'.');
  });
});
