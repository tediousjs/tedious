import { Connection } from '../../src/tedious';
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

  it('defaults the port to 1433', function() {
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.port, 1433);
    assert.isUndefined(connection.config.options.instanceName);
    ensureConnectionIsClosed(connection, () => {});
  });

  it('does not default the port when an instance name is given', function() {
    config.options.instanceName = 'SQLEXPRESS';
    const connection = new Connection(config);
    assert.isUndefined(connection.config.options.port);
    assert.strictEqual(connection.config.options.instanceName, 'SQLEXPRESS');
    ensureConnectionIsClosed(connection, () => {});
  });

  it('accepts both a port and an instance name', function() {
    config.options.instanceName = 'SQLEXPRESS';
    config.options.port = 1434;
    const connection = new Connection(config);
    assert.strictEqual(connection.config.options.port, 1434);
    assert.strictEqual(connection.config.options.instanceName, 'SQLEXPRESS');
    ensureConnectionIsClosed(connection, () => {});
  });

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
