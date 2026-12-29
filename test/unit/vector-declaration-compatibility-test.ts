import { assert } from 'chai';
import { getEventListeners } from 'events';
import * as sinon from 'sinon';

import { Connection, Request, RequestError, TYPES } from '../../src/tedious';
import RpcRequestPayload from '../../src/rpcrequest-payload';

describe('VECTOR declaration compatibility', function() {
  afterEach(function() {
    sinon.restore();
  });

  for (const method of ['execSql', 'prepare'] as const) {
    for (const alreadyAborted of [false, true]) {
      it(`${method} preserves synchronous null-TVP errors with ${alreadyAborted ? 'an aborted' : 'an active'} signal`, async function() {
        const connection = new Connection({ server: 'localhost', options: { vectorTypeSupport: 'off' } });
        const controller = new AbortController();
        if (alreadyAborted) {
          controller.abort();
        }
        let callbackCount = 0;
        const request = new Request('SELECT 1', () => { callbackCount++; });
        request.addParameter('tvp', TYPES.TVP, null);
        const callback = request.callback;

        assert.throws(() => connection[method](request, { signal: controller.signal }), TypeError);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.strictEqual(callbackCount, 0);
        assert.lengthOf(getEventListeners(controller.signal, 'abort'), 0);
        assert.strictEqual(request.callback, callback);
        assert.isFalse(request.canceled);
      });
    }
  }

  it('propagates even an EPARAM thrown by a non-VECTOR declaration unchanged', function() {
    const connection = new Connection({ server: 'localhost' });
    const failure = new RequestError('custom declaration failed', 'EPARAM');
    const type = { ...TYPES.Int, declaration: () => { throw failure; } };
    const request = new Request('SELECT 1', () => assert.fail('unexpected callback'));
    request.addParameter('custom', type, 1);
    request.addParameter('v', TYPES.Vector);

    assert.throws(() => connection.prepare(request), failure);
  });

  it('does not reject malformed non-VECTOR TVP columns during vector checks', function() {
    const connection = new Connection({ server: 'localhost', options: { vectorTypeSupport: 'off' } });
    let callbackError: Error | null | undefined;
    const request = new Request('procedure', (error) => { callbackError = error; });
    request.addParameter('tvp', TYPES.TVP, { columns: [null], rows: [] });

    assert.doesNotThrow(() => connection.callProcedure(request));
    assert.instanceOf(callbackError, RequestError);
    assert.strictEqual((callbackError as RequestError).code, 'EINVALIDSTATE');
  });

  it('reports the first failing declaration when VECTOR precedes another type', async function() {
    const connection = new Connection({ server: 'localhost' });
    let laterDeclarationCalled = false;
    const type = { ...TYPES.Int, declaration: () => { laterDeclarationCalled = true; throw new Error('later failure'); } };
    let request!: Request;
    const completed = new Promise<Error | null | undefined>((resolve) => {
      request = new Request('SELECT 1', resolve);
    });
    request.addParameter('v', TYPES.Vector);
    request.addParameter('custom', type, 1);

    connection.prepare(request);
    const error = await completed;
    assert.instanceOf(error, RequestError);
    assert.strictEqual((error as RequestError).constructor, RequestError);
    assert.strictEqual((error as RequestError).code, 'EPARAM');
    assert.isFalse(laterDeclarationCalled);
  });

  for (const alreadyAborted of [false, true]) {
    it(`reports a VECTOR declaration error asynchronously with ${alreadyAborted ? 'an aborted' : 'an active'} signal`, async function() {
      const connection = new Connection({ server: 'localhost' });
      const controller = new AbortController();
      if (alreadyAborted) {
        controller.abort();
      }
      let callbackCount = 0;
      let synchronous = true;
      let request!: Request;
      const completed = new Promise<Error | null | undefined>((resolve) => {
        request = new Request('SELECT @v', (error) => {
          assert.isFalse(synchronous);
          callbackCount++;
          resolve(error);
        });
      });
      request.addParameter('v', TYPES.Vector);
      const callback = request.callback;
      assert.doesNotThrow(() => connection.prepare(request, { signal: controller.signal }));
      synchronous = false;
      const error = await completed;
      assert.instanceOf(error, RequestError);
      assert.strictEqual((error as RequestError).code, 'EPARAM');
      assert.include((error as RequestError).message, 'Validation failed for parameter \'v\'.');
      assert.instanceOf((error as RequestError).cause, TypeError);
      assert.strictEqual(callbackCount, 1);
      assert.strictEqual(request.callback, callback);
      assert.lengthOf(getEventListeners(controller.signal, 'abort'), 0);
      assert.isFalse(request.canceled);
    });
  }

  it('emits one asynchronous error for an invalid VECTOR declaration when a listener is registered', async function() {
    const connection = new Connection({ server: 'localhost' });
    const send = sinon.spy(connection, 'makeRequest');
    const callback = sinon.spy();
    const error = sinon.spy();
    const prepared = sinon.spy();
    const completed = sinon.spy();
    const request = new Request('SELECT @v', callback);
    request.addParameter('v', TYPES.Vector, new Float32Array([NaN]));
    request.on('error', error);
    request.on('prepared', prepared);
    request.on('requestCompleted', completed);

    connection.prepare(request);
    assert.isFalse(error.called);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.isTrue(error.calledOnce);
    assert.instanceOf(error.firstCall.args[0], RequestError);
    assert.strictEqual(error.firstCall.args[0].code, 'EPARAM');
    assert.isFalse(callback.called);
    assert.isFalse(prepared.called);
    assert.isFalse(completed.called);
    assert.isFalse(send.called);
    assert.isFalse(request.preparing);
  });

  it('clears canceled state before an error listener retries a failed VECTOR prepare', async function() {
    const connection = new Connection({ server: 'localhost' });
    const send = sinon.stub(connection, 'makeRequest').callsFake((request) => {
      request.callback(request.canceled ? new RequestError('Canceled.', 'ECANCEL') : undefined);
    });
    const errors: Error[] = [];
    let canceledOnError: boolean | undefined;
    const request = new Request('SELECT @v', () => {});
    request.addParameter('v', TYPES.Vector, new Float32Array([NaN]));
    request.on('error', (error) => {
      errors.push(error);
      if (errors.length === 1) {
        canceledOnError = request.canceled;
        request.parameters[0].value = new Float32Array([1, 2, 3]);
        connection.prepare(request);
      }
    });
    const prepared = sinon.spy();
    request.on('prepared', prepared);
    request.canceled = true;

    connection.prepare(request);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.lengthOf(errors, 1);
    assert.isFalse(canceledOnError);
    assert.isTrue(prepared.calledOnce);
    assert.isTrue(send.calledOnce);
    assert.isFalse(request.canceled);
  });

  for (const wasActive of [false, true]) {
    it(`keeps preflight failures off the error event when a request ${wasActive ? 'finishes' : 'starts'} before delivery`, async function() {
      const connection = new Connection({ server: 'localhost' });
      const callback = sinon.spy();
      const error = sinon.spy();
      const request = new Request('SELECT @v', callback);
      request.addParameter('v', TYPES.Vector, new Float32Array([NaN]));
      request.on('error', error);
      connection.request = wasActive ? request : undefined;
      connection.prepare(request);

      const activeError = new RequestError('active failure', 'EREQUEST');
      connection.request = wasActive ? undefined : request;
      request.preparing = !wasActive;
      request.error = activeError;
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.isTrue(callback.calledOnce);
      assert.instanceOf(callback.firstCall.args[0], RequestError);
      assert.notStrictEqual(callback.firstCall.args[0], activeError);
      assert.isFalse(error.called);
      assert.strictEqual(request.preparing, !wasActive);
      assert.strictEqual(request.error, activeError);
    });
  }

  for (const originalError of [undefined, new RequestError('original failure', 'EREQUEST')]) {
    it(`preserves an active request's ${originalError ? 'error' : 'successful result'} when a second prepare fails`, async function() {
      const connection = new Connection({ server: 'localhost' });
      let callbackCount = 0;
      let completedCount = 0;
      const request = new Request('SELECT @v', () => { callbackCount++; });
      request.addParameter('v', TYPES.Vector);
      const errorEvent = sinon.spy();
      request.on('error', errorEvent);
      request.on('requestCompleted', () => { completedCount++; });
      connection.request = request;
      request.error = originalError;
      const callback = request.callback;
      const completed = new Promise<Error | null | undefined>((resolve) => {
        request.userCallback = (error) => { callbackCount++; resolve(error); };
      });

      connection.prepare(request);
      assert.instanceOf(await completed, RequestError);
      assert.strictEqual(callbackCount, 1);
      assert.strictEqual(completedCount, 0);
      assert.isFalse(errorEvent.called);
      assert.strictEqual(request.callback, callback);
      assert.strictEqual(connection.request, request);
      assert.strictEqual(request.error, originalError);
      assert.isFalse(request.canceled);
      let activeError: Error | null | undefined;
      request.userCallback = (error) => { callbackCount++; activeError = error; };
      request.callback(request.error);
      assert.strictEqual(activeError, originalError);
      assert.strictEqual(callbackCount, 2);
      assert.strictEqual(completedCount, 1);
    });
  }

  for (const value of [42, [], new Float64Array([1]), new Float32Array(), new Float32Array(1999), new Float32Array([NaN]), new Float32Array([Infinity])]) {
    it(`rejects invalid prepare input ${Object.prototype.toString.call(value)} locally`, async function() {
      const connection = new Connection({ server: 'localhost' });
      const send = sinon.spy(connection, 'makeRequest');
      let request!: Request;
      const completed = new Promise<Error | null | undefined>((resolve) => {
        request = new Request('SELECT @v', resolve);
      });
      request.addParameter('v', TYPES.Vector, value);

      assert.doesNotThrow(() => connection.prepare(request));
      const error = await completed;
      assert.instanceOf(error, RequestError);
      assert.strictEqual((error as RequestError).code, 'EPARAM');
      assert.instanceOf(error?.cause, TypeError);
      assert.isFalse(send.called);
    });
  }

  for (const type of [TYPES.Int, TYPES.Vector]) {
    it(`gives an already-aborted bulk signal precedence for ${type.name} and closes its row source`, async function() {
      const connection = new Connection({ server: 'localhost', options: { vectorTypeSupport: 'off' } });
      connection.state = connection.STATE.LOGGED_IN;
      const signal = AbortSignal.abort(new Error('already aborted'));
      let closed = false;
      async function* rows() {
        try {
          yield [null];
        } finally {
          closed = true;
        }
      }
      const error = await new Promise<Error | null | undefined>((resolve) => {
        const bulkLoad = connection.newBulkLoad('#bulk', resolve);
        bulkLoad.addColumn('v', type, type === TYPES.Vector ? { length: 3 } : {});
        connection.execBulkLoad(bulkLoad, rows(), { signal });
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.instanceOf(error, RequestError);
      assert.strictEqual((error as RequestError).code, 'ABORT_ERR');
      assert.strictEqual(error?.cause, signal.reason);
      assert.isTrue(closed);
      assert.lengthOf(getEventListeners(signal, 'abort'), 0);
    });
  }

  const Float16Array = (globalThis as { Float16Array?: new (values: number[]) => ArrayLike<number> }).Float16Array;
  for (const baseType of ['float32', 'float16'] as const) {
    it(`retains inferred ${baseType} metadata for NULL and rejects wrong shapes before sending`, async function() {
      if (baseType === 'float16' && !Float16Array) {
        this.skip();
      }
      const vector = (values: number[]) => (baseType === 'float16' ? new Float16Array!(values) : new Float32Array(values));
      const connection = new Connection({ server: 'localhost' });
      const payloads: RpcRequestPayload[] = [];
      sinon.stub(connection, 'makeRequest').callsFake((request, packetType, payload) => {
        assert.instanceOf(payload, RpcRequestPayload);
        payloads.push(payload as RpcRequestPayload);
        request.callback(undefined);
      });
      const request = new Request('SELECT @v', () => {});
      request.addParameter('v', TYPES.Vector, vector([1, 2, 3]));
      connection.prepare(request);
      assert.isUndefined(request.parameters[0].length);
      assert.isUndefined(request.parameters[0].baseType);
      assert.deepEqual(request.preparedVectorParameters.get('v'), { length: 3, baseType });

      const wrongBaseType = baseType === 'float16' ? new Float32Array([1, 2, 3]) : Float16Array ? new Float16Array([1, 2, 3]) : new Float64Array([1, 2, 3]);
      for (const value of [vector([4, 5, 6]), null, vector([1, 2]), new Float64Array([1, 2, 3]), wrongBaseType, vector([7, 8, 9])]) {
        const previousCount = payloads.length;
        const error = await new Promise<Error | null | undefined>((resolve) => {
          request.userCallback = resolve;
          connection.execute(request, { v: value });
        });
        if (value !== null && (value.length !== 3 || value instanceof Float64Array || value === wrongBaseType)) {
          assert.instanceOf(error, RequestError);
          assert.strictEqual((error as RequestError).code, 'EPARAM');
          assert.strictEqual(payloads.length, previousCount);
        } else {
          assert.ifError(error);
          assert.strictEqual(payloads.length, previousCount + 1);
          const parameter = payloads[payloads.length - 1].parameters[1];
          assert.deepInclude(parameter.data, { value, length: 3, baseType });
        }
      }
    });
  }

  for (const originalError of [undefined, new RequestError('original execution failure', 'EREQUEST')]) {
    it(`isolates an overlapping VECTOR execute validation failure from the active request's ${originalError ? 'error' : 'success'}`, async function() {
      const connection = new Connection({ server: 'localhost' });
      const callbackErrors: (Error | null | undefined)[] = [];
      const request = new Request('SELECT @v UNION ALL SELECT @v', (error) => { callbackErrors.push(error); });
      request.addParameter('v', TYPES.Vector, new Float32Array([1, 2, 3]));
      const send = sinon.stub(connection, 'makeRequest').callsFake((request) => request.callback(undefined));
      connection.prepare(request);
      send.callsFake((request) => {
        connection.request = request;
        request.error = originalError;
      });
      const completed = sinon.spy();
      const canceled = sinon.spy(request, 'cancel');
      request.on('requestCompleted', completed);
      const rows: unknown[] = [];
      const controller = new AbortController();
      request.on('row', (row) => {
        rows.push(row);
        if (rows.length === 1) {
          connection.execute(request, { v: new Float32Array([1, 2]) }, { signal: controller.signal });
        }
      });

      connection.execute(request, { v: new Float32Array([4, 5, 6]) });
      const callback = request.callback;
      request.canceled = true;
      request.emit('row', [4, 5, 6]);
      assert.isEmpty(callbackErrors);
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.lengthOf(callbackErrors, 1);
      assert.instanceOf(callbackErrors[0], RequestError);
      assert.strictEqual((callbackErrors[0] as RequestError).code, 'EPARAM');
      assert.strictEqual(request.error, originalError);
      assert.strictEqual(request.callback, callback);
      assert.strictEqual(connection.request, request);
      assert.isTrue(request.canceled);
      assert.isFalse(canceled.called);
      assert.isFalse(completed.called);
      assert.lengthOf(getEventListeners(controller.signal, 'abort'), 0);
      assert.strictEqual(send.callCount, 2);

      request.emit('row', [4, 5, 6]);
      connection.request = undefined;
      request.callback(request.error, 2);
      assert.deepEqual(rows, [[4, 5, 6], [4, 5, 6]]);
      assert.lengthOf(callbackErrors, 2);
      assert.strictEqual(callbackErrors[1], originalError);
      assert.strictEqual(completed.callCount, 1);
      assert.isFalse(request.canceled);
    });
  }

  it('keeps metadata from the successful prepare if a subsequent prepare fails', function() {
    const connection = new Connection({ server: 'localhost' });
    const request = new Request('SELECT @v', () => {});
    request.addParameter('v', TYPES.Vector, new Float32Array([1, 2, 3]));
    const send = sinon.stub(connection, 'makeRequest').callsFake((request) => request.callback(undefined));
    connection.prepare(request);
    request.parameters[0].value = new Float32Array([1, 2]);
    request.on('error', () => {});
    send.callsFake((request) => request.callback(new RequestError('prepare failed')));
    connection.prepare(request);
    assert.deepEqual(request.preparedVectorParameters.get('v'), { length: 3, baseType: 'float32' });
  });

  it('does not wrap an execution validation error from a non-VECTOR parameter', async function() {
    const connection = new Connection({ server: 'localhost' });
    const failure = new RangeError('original validation error');
    const type = { ...TYPES.Int, validate: () => { throw failure; } };
    let request!: Request;
    const completed = new Promise<Error | null | undefined>((resolve) => {
      request = new Request('SELECT @n', resolve);
    });
    request.addParameter('n', type);
    connection.execute(request, { n: 1 });
    assert.strictEqual(await completed, failure);
  });
});
