import { assert } from 'chai';
import os from 'os';
import * as sinon from 'sinon';
import packageJson from '../../package.json';
import createUserAgent from '../../src/user-agent';
import { ApplicationId } from '../../src/application-id';

describe('User Agent V2', function() {
  let typeStub: sinon.SinonStub<[], string>;
  let releaseStub: sinon.SinonStub<[], string>;
  let versionStub: sinon.SinonStub<[], string>;

  beforeEach(function() {
    sinon.stub(process, 'platform').value('linux');
    sinon.stub(process, 'arch').value('x64');
    sinon.stub(process.versions, 'node').value('22.1.0');
    typeStub = sinon.stub(os, 'type').returns('Linux');
    releaseStub = sinon.stub(os, 'release').returns('6.8.0');
    versionStub = sinon.stub(os, 'version').returns('#1 SMP');
    sinon.stub(packageJson, 'version').value('20.0.0-beta.1+build');
  });

  afterEach(function() {
    sinon.restore();
  });

  it('reports driver and runtime details in the nine-field V2 format', function() {
    assert.strictEqual(createUserAgent(), '2|Tedious|20.0.0-beta.1+build|X64|Linux|Linux 6.8.0 _1 SMP|Node.js 22.1.0|0|0');
  });

  it('serializes named and custom application IDs as uppercase hexadecimal', function() {
    assert.strictEqual(createUserAgent(ApplicationId.TypeOrm),
                       '2|Tedious|20.0.0-beta.1+build|X64|Linux|Linux 6.8.0 _1 SMP|Node.js 22.1.0|4|0');
    assert.strictEqual(createUserAgent(0xABCD).split('|')[7], 'ABCD');
    assert.strictEqual(createUserAgent(0xFFFF).split('|')[7], 'FFFF');
    assert.strictEqual(createUserAgent(0).split('|')[7], '0');
  });

  for (const [arch, expected] of [
    ['ia32', 'X86'],
    ['x64', 'X64'],
    ['arm', 'Arm'],
    ['arm64', 'Arm64'],
    ['s390x', 'S390x'],
    ['loong64', 'LoongArch6'], // Truncated to the 10-character Arch limit, as in SqlClient.
    ['riscv64', 'RiscV64'],
    ['mips', 'mips']
  ]) {
    it(`reports ${arch} using SqlClient's architecture name ${expected}`, function() {
      sinon.stub(process, 'arch').value(arch);
      assert.strictEqual(createUserAgent().split('|')[3], expected);
    });
  }

  it('reports little-endian ppc64 as Ppc64le', function() {
    sinon.stub(process, 'arch').value('ppc64');
    sinon.stub(os, 'endianness').returns('LE');
    assert.strictEqual(createUserAgent().split('|')[3], 'Ppc64le');
  });

  it('reports Windows OS info like .NET OSDescription', function() {
    sinon.stub(process, 'platform').value('win32');
    releaseStub.returns('10.0.22631');
    assert.strictEqual(createUserAgent().split('|')[5], 'Microsoft Windows 10.0.22631');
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
    sinon.stub(process.versions, 'node').value('22|test\r');
    typeStub.returns('Lin|ux');
    releaseStub.returns('6.8\n\u00e9');
    versionStub.returns('#1');

    assert.strictEqual(createUserAgent(), '2|Tedious|20.0_beta__|x_64|Linux|Lin_ux 6.8__ _1|Node.js 22_test|0|0');
  });

  it('limits each sourced field without dropping V2 fields or exceeding 256 characters', function() {
    sinon.stub(packageJson, 'version').value('v'.repeat(100));
    sinon.stub(process, 'arch').value('a'.repeat(100));
    sinon.stub(process.versions, 'node').value('n'.repeat(100));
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
    versionStub.returns('');

    assert.strictEqual(createUserAgent(), '2|Tedious|Unknown|Unknown|Linux|Unknown|Node.js 22.1.0|0|0');
  });
});
