import { Connection, ISOLATION_LEVEL, RegisteredApplication, TYPES } from '../../src/tedious';
import { assert } from 'chai';
import * as sinon from 'sinon';
import MessageIO from '../../src/message-io';

function login(connection: Connection): { userAgent: string, appName: string } {
  const messageIo = sinon.createStubInstance(MessageIO);
  connection.messageIo = messageIo;
  connection.sendLogin7Packet();

  const [type, data] = messageIo.sendMessage.getCall(0).args;
  assert.strictEqual(type, 0x10);
  assert.instanceOf(data, Buffer);
  const featureOffset = data.readUInt32LE(data.readUInt16LE(56));
  assert.strictEqual(data[featureOffset], 0x10);
  const userAgentLength = data.readUInt32LE(featureOffset + 1);
  const appNameOffset = data.readUInt16LE(48);
  const appNameLength = data.readUInt16LE(50) * 2;
  assert.strictEqual(data.readUInt32LE(0), data.length);

  return {
    userAgent: data.toString('ucs2', featureOffset + 5, featureOffset + 5 + userAgentLength),
    appName: data.toString('ucs2', appNameOffset, appNameOffset + appNameLength)
  };
}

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

  it('keeps the registered application independent of appName', function() {
    const connection = new Connection({
      server: 'localhost',
      options: { appName: 'Sequelize' }
    });
    const result = login(connection);
    assert.strictEqual(result.appName, 'Sequelize');
    assert.strictEqual(result.userAgent.split('|')[7], '0');
  });

  it('sends each connection identity during login without leaking it to other connections', function() {
    const config = {
      server: 'localhost',
      options: { appName: 'my-service', registeredApplication: RegisteredApplication.Sequelize }
    };
    const connection = new Connection(config);
    const customConnection = new Connection({
      server: 'localhost',
      options: { registeredApplication: 0xCAFE }
    });

    assert.strictEqual(login(connection).userAgent.split('|')[7], 'C001');
    assert.strictEqual(login(customConnection).userAgent.split('|')[7], 'CAFE');
    const repeatedLogin = login(connection);
    assert.strictEqual(repeatedLogin.userAgent.split('|')[7], 'C001');
    assert.strictEqual(repeatedLogin.appName, 'my-service');
    assert.strictEqual(config.options.registeredApplication, RegisteredApplication.Sequelize);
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
});
