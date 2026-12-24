import { Connection } from '../../src/tedious';
import { useUTCDeprecationWarning } from '../../src/token/handler';
import { assert } from 'chai';
import * as sinon from 'sinon';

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

  describe('useTemporal and useUTC options', function() {
    let emitWarning: sinon.SinonStub;
    let previouslyEmitted: boolean;

    beforeEach(function() {
      previouslyEmitted = useUTCDeprecationWarning.emitted;
      useUTCDeprecationWarning.emitted = false;
      emitWarning = sinon.stub(process, 'emitWarning');
    });

    afterEach(function() {
      emitWarning.restore();
      useUTCDeprecationWarning.emitted = previouslyEmitted;
    });

    it('defaults to Date mode with useUTC enabled', function() {
      const connection = new Connection(config);
      assert.isFalse(connection.config.options.useTemporal);
      assert.isTrue(connection.config.options.useUTC);
      ensureConnectionIsClosed(connection, () => {});
      sinon.assert.notCalled(emitWarning);
    });

    it('stores useUTC without a warning when useTemporal is not enabled', function() {
      for (const value of [true, false]) {
        config.options.useUTC = value;
        const connection = new Connection(config);
        assert.strictEqual(connection.config.options.useUTC, value);
        ensureConnectionIsClosed(connection, () => {});
      }
      sinon.assert.notCalled(emitWarning);
    });

    it('accepts a boolean useTemporal value', function() {
      for (const value of [true, false]) {
        config.options.useTemporal = value;
        const connection = new Connection(config);
        assert.strictEqual(connection.config.options.useTemporal, value);
        ensureConnectionIsClosed(connection, () => {});
      }
      sinon.assert.notCalled(emitWarning);
    });

    it('keeps the option per connection', function() {
      const temporal = new Connection({ ...config, options: { ...config.options, useTemporal: true } });
      const dates = new Connection(config);
      assert.isTrue(temporal.config.options.useTemporal);
      assert.isFalse(dates.config.options.useTemporal);
      ensureConnectionIsClosed(temporal, () => {});
      ensureConnectionIsClosed(dates, () => {});
    });

    it('rejects a non-boolean useTemporal value', function() {
      for (const value of [null, 1, 'true', {}]) {
        config.options.useTemporal = value;
        assert.throws(() => new Connection(config), TypeError, 'The "config.options.useTemporal" property must be of type boolean.');
      }
    });

    it('emits a deprecation warning once when useUTC is set with useTemporal enabled', function() {
      config.options.useTemporal = true;
      for (const value of [true, false]) {
        config.options.useUTC = value;
        const connection = new Connection(config);
        ensureConnectionIsClosed(connection, () => {});
      }
      sinon.assert.calledOnceWithExactly(emitWarning, sinon.match(/useUTC/), { type: 'DeprecationWarning', code: 'TEDIOUS_DEP_USE_UTC' });
    });

    it('does not warn when useTemporal is enabled without useUTC', function() {
      config.options.useTemporal = true;
      config.options.useUTC = undefined;
      const connection = new Connection(config);
      ensureConnectionIsClosed(connection, () => {});
      sinon.assert.notCalled(emitWarning);
    });

    it('rejects a non-boolean useUTC value', function() {
      for (const useTemporal of [false, true]) {
        for (const value of [null, 1, 'true', {}]) {
          config.options.useTemporal = useTemporal;
          config.options.useUTC = value;
          assert.throws(() => new Connection(config), TypeError, 'The "config.options.useUTC" property must be of type boolean.');
        }
      }
      sinon.assert.notCalled(emitWarning);
    });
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
