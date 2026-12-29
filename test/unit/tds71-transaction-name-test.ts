import { assert } from 'chai';
import { Connection, Request } from '../../src/tedious';

/**
 * Creates a connection configured for TDS 7.1 that does not connect anywhere,
 * and records the SQL text of every batch it would execute.
 */
function createConnection(): { connection: Connection, batches: string[] } {
  const connection = new Connection({
    server: 'localhost',
    options: { tdsVersion: '7_1' }
  });

  const batches: string[] = [];
  connection.execSqlBatch = (request: Request) => {
    batches.push(request.sqlTextOrProcedure as string);
  };

  return { connection, batches };
}

describe('transaction names with TDS 7.1', function() {
  it('quotes the name as a delimited identifier', function() {
    const { connection, batches } = createConnection();

    connection.beginTransaction(() => {}, 'myTran');
    connection.saveTransaction(() => {}, 'mySavepoint');
    connection.rollbackTransaction(() => {}, 'mySavepoint');
    connection.commitTransaction(() => {}, 'myTran');

    assert.deepEqual(batches, [
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED;BEGIN TRAN [myTran]',
      'SAVE TRAN [mySavepoint]',
      'ROLLBACK TRAN [mySavepoint]',
      'COMMIT TRAN [myTran]'
    ]);
  });

  it('doubles closing brackets in the name', function() {
    const { connection, batches } = createConnection();

    connection.beginTransaction(() => {}, 'a]b; SELECT 1; --');
    connection.saveTransaction(() => {}, 'a]b; SELECT 1; --');
    connection.rollbackTransaction(() => {}, 'a]b; SELECT 1; --');
    connection.commitTransaction(() => {}, 'a]b; SELECT 1; --');

    assert.deepEqual(batches, [
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED;BEGIN TRAN [a]]b; SELECT 1; --]',
      'SAVE TRAN [a]]b; SELECT 1; --]',
      'ROLLBACK TRAN [a]]b; SELECT 1; --]',
      'COMMIT TRAN [a]]b; SELECT 1; --]'
    ]);
  });

  it('omits the name for unnamed transactions', function() {
    const { connection, batches } = createConnection();

    connection.beginTransaction(() => {});
    connection.rollbackTransaction(() => {});
    connection.beginTransaction(() => {});
    connection.commitTransaction(() => {});

    assert.deepEqual(batches, [
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED;BEGIN TRAN',
      'ROLLBACK TRAN',
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED;BEGIN TRAN',
      'COMMIT TRAN'
    ]);
  });
});
