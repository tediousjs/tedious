import { assert } from 'chai';
import os from 'os';
import * as sinon from 'sinon';
import packageJson from '../../package.json';
import createUserAgent from '../../src/user-agent';
import { RegisteredApplication } from '../../src/registered-application';

describe('User Agent V2', function() {
  let typeStub: sinon.SinonStub<[], string>;
  let releaseStub: sinon.SinonStub<[], string>;

  beforeEach(function() {
    sinon.stub(process, 'platform').value('linux');
    sinon.stub(process, 'arch').value('x64');
    sinon.stub(process, 'version').value('v22.1.0');
    typeStub = sinon.stub(os, 'type').returns('Linux');
    releaseStub = sinon.stub(os, 'release').returns('6.8.0');
    sinon.stub(packageJson, 'version').value('20.0.0-beta.1+build');
  });

  afterEach(function() {
    sinon.restore();
  });

  it('reports driver and runtime details in the nine-field V2 format', function() {
    assert.strictEqual(createUserAgent(), '2|Tedious|20.0.0-beta.1+build|x64|Linux|Linux 6.8.0|Node.js v22.1.0|0|0');
  });

  it('serializes registered and custom application IDs as uppercase hexadecimal', function() {
    assert.strictEqual(createUserAgent(RegisteredApplication.TypeOrm),
                       '2|Tedious|20.0.0-beta.1+build|x64|Linux|Linux 6.8.0|Node.js v22.1.0|C003|0');
    assert.strictEqual(createUserAgent(0xABCD).split('|')[7], 'ABCD');
    assert.strictEqual(createUserAgent(0xFFFF).split('|')[7], 'FFFF');
    assert.strictEqual(createUserAgent(0).split('|')[7], '0');
  });

  for (const [platform, expected] of [
    ['win32', 'Windows'],
    ['linux', 'Linux'],
    ['darwin', 'macOS'],
    ['freebsd', 'FreeBSD'],
    ['android', 'Unknown'],
    ['aix', 'Unknown'],
    ['openbsd', 'Unknown']
  ]) {
    it(`maps ${platform} to ${expected}`, function() {
      sinon.stub(process, 'platform').value(platform);
      assert.strictEqual(createUserAgent().split('|')[4], expected);
    });
  }

  it('replaces delimiters, control characters and non-ASCII characters in sourced fields', function() {
    sinon.stub(packageJson, 'version').value('20.0|beta\n\u00e9');
    sinon.stub(process, 'arch').value('x|64');
    sinon.stub(process, 'version').value('v22|test\r');
    typeStub.returns('Lin|ux');
    releaseStub.returns('6.8\n\u00e9');

    assert.strictEqual(createUserAgent(), '2|Tedious|20.0_beta__|x_64|Linux|Lin_ux 6.8__|Node.js v22_test|0|0');
  });

  it('limits each sourced field without dropping V2 fields or exceeding 256 characters', function() {
    sinon.stub(packageJson, 'version').value('v'.repeat(100));
    sinon.stub(process, 'arch').value('a'.repeat(100));
    sinon.stub(process, 'version').value('n'.repeat(100));
    typeStub.returns('o'.repeat(100));
    releaseStub.returns('r'.repeat(100));

    const userAgent = createUserAgent(0xFFFF);
    assert.deepEqual(userAgent.split('|'), [
      '2', 'Tedious', 'v'.repeat(24), 'a'.repeat(10), 'Linux',
      'o'.repeat(44), 'Node.js ' + 'n'.repeat(36), 'FFFF', '0'
    ]);
    assert.isAtMost(userAgent.length, 256);
  });

  it('uses Unknown for empty or whitespace-only environment fields', function() {
    sinon.stub(packageJson, 'version').value('');
    sinon.stub(process, 'arch').value(' \t ');
    typeStub.returns('');
    releaseStub.returns('  ');

    assert.strictEqual(createUserAgent(), '2|Tedious|Unknown|Unknown|Linux|Unknown|Node.js v22.1.0|0|0');
  });
});
