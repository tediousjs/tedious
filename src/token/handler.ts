import Connection from '../connection';
import Request from '../request';
import { ConnectionError, RequestError } from '../errors';
import { type ColumnMetadata } from './colmetadata-token-parser';
import {
  BeginTransactionEnvChangeToken,
  CharsetEnvChangeToken,
  ColInfoToken,
  CollationChangeToken,
  ColMetadataToken,
  CommitTransactionEnvChangeToken,
  DatabaseEnvChangeToken,
  DatabaseMirroringPartnerEnvChangeToken,
  DoneInProcToken,
  DoneProcToken,
  DoneToken,
  ErrorMessageToken,
  FeatureExtAckToken,
  FedAuthInfoToken,
  InfoMessageToken,
  LanguageEnvChangeToken,
  LoginAckToken,
  NBCRowToken,
  OrderToken,
  PacketSizeEnvChangeToken,
  ResetConnectionEnvChangeToken,
  ReturnStatusToken,
  ReturnValueToken,
  RollbackTransactionEnvChangeToken,
  RoutingEnvChangeToken,
  RowToken,
  SSPIToken,
  TabNameToken,
  Token
} from './token';
import BulkLoad from '../bulk-load';
import { keyStateOf, releaseCiphers, useCiphers } from '../always-encrypted/column-decryption';
import { assertSupportedEncryption, loadColumnEncryptionKeys, type ColumnEncryptionCiphers } from '../always-encrypted/key-cache';
import { COLUMN_ENCRYPTION_VERSION, type ColumnEncryptionKeyInfo } from '../always-encrypted/types';
import { decryptValue } from '../value-parser';

export class UnexpectedTokenError extends Error {
  constructor(handler: TokenHandler, token: Token) {
    super('Unexpected token `' + token.name + '` in `' + handler.constructor.name + '`');
  }
}

/**
 * Emits a warning (once per process) when a connection is established
 * using TDS 7.1.
 *
 * @private
 */
export const tds71DeprecationWarning = {
  emitted: false,

  emit() {
    if (this.emitted) {
      return;
    }
    this.emitted = true;

    process.emitWarning(
      'Support for TDS 7.1 (used by SQL Server 2000) is deprecated and will be removed in a future version of `tedious`.',
      { type: 'DeprecationWarning', code: 'TEDIOUS_DEP_TDS71' }
    );
  }
};

/**
 * @private
 */
export const azureActiveDirectoryPasswordDeprecationWarning = {
  emitted: false,

  emit() {
    if (this.emitted) {
      return;
    }
    this.emitted = true;

    process.emitWarning(
      'Support for `azure-active-directory-password` authentication is deprecated and will be removed in a future version of `tedious`. Use `token-credential` authentication with a suitable credential instead.',
      { type: 'DeprecationWarning', code: 'TEDIOUS_DEP_AAD_PASSWORD' }
    );
  }
};

export class TokenHandler {
  onInfoMessage(token: InfoMessageToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onErrorMessage(token: ErrorMessageToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onSSPI(token: SSPIToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onDatabaseChange(token: DatabaseEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onLanguageChange(token: LanguageEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onCharsetChange(token: CharsetEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onSqlCollationChange(token: CollationChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onRoutingChange(token: RoutingEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onPacketSizeChange(token: PacketSizeEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onResetConnection(token: ResetConnectionEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onBeginTransaction(token: BeginTransactionEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onCommitTransaction(token: CommitTransactionEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onRollbackTransaction(token: RollbackTransactionEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onFedAuthInfo(token: FedAuthInfoToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onFeatureExtAck(token: FeatureExtAckToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onLoginAck(token: LoginAckToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onColMetadata(token: ColMetadataToken): void | Promise<void> {
    throw new UnexpectedTokenError(this, token);
  }

  onTabName(token: TabNameToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onColInfo(token: ColInfoToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onOrder(token: OrderToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onRow(token: RowToken | NBCRowToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onReturnStatus(token: ReturnStatusToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onReturnValue(token: ReturnValueToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onDoneProc(token: DoneProcToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onDoneInProc(token: DoneInProcToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onDone(token: DoneToken) {
    throw new UnexpectedTokenError(this, token);
  }

  onDatabaseMirroringPartner(token: DatabaseMirroringPartnerEnvChangeToken) {
    throw new UnexpectedTokenError(this, token);
  }
}

/**
 * A handler for tokens received in the response message to the initial SQL Batch request
 * that sets up different connection settings.
 */
export class InitialSqlTokenHandler extends TokenHandler {
  declare connection: Connection;

  constructor(connection: Connection) {
    super();

    this.connection = connection;
  }

  onInfoMessage(token: InfoMessageToken) {
    this.connection.emit('infoMessage', token);
  }

  onErrorMessage(token: ErrorMessageToken) {
    this.connection.emit('errorMessage', token);
  }

  onDatabaseChange(token: DatabaseEnvChangeToken) {
    this.connection.emit('databaseChange', token.newValue);
  }

  onLanguageChange(token: LanguageEnvChangeToken) {
    this.connection.emit('languageChange', token.newValue);
  }

  onCharsetChange(token: CharsetEnvChangeToken) {
    this.connection.emit('charsetChange', token.newValue);
  }

  onSqlCollationChange(token: CollationChangeToken) {
    this.connection.databaseCollation = token.newValue;
  }

  onPacketSizeChange(token: PacketSizeEnvChangeToken) {
    this.connection.messageIo.packetSize(token.newValue);
  }

  onBeginTransaction(token: BeginTransactionEnvChangeToken) {
    this.connection.transactionDescriptors.push(token.newValue);
    this.connection.inTransaction = true;
  }

  onCommitTransaction(token: CommitTransactionEnvChangeToken) {
    this.connection.transactionDescriptors.length = 1;
    this.connection.inTransaction = false;
  }

  onRollbackTransaction(token: RollbackTransactionEnvChangeToken) {
    this.connection.transactionDescriptors.length = 1;
    // An outermost transaction was rolled back. Reset the transaction counter
    this.connection.inTransaction = false;
    this.connection.emit('rollbackTransaction');
  }

  onColMetadata(token: ColMetadataToken) {
    this.connection.emit('error', new Error("Received 'columnMetadata' when no sqlRequest is in progress"));
    this.connection.close();
  }

  onOrder(token: OrderToken) {
    this.connection.emit('error', new Error("Received 'order' when no sqlRequest is in progress"));
    this.connection.close();
  }

  onRow(token: RowToken | NBCRowToken) {
    this.connection.emit('error', new Error("Received 'row' when no sqlRequest is in progress"));
    this.connection.close();
  }

  onReturnStatus(token: ReturnStatusToken) {
    // Do nothing
  }

  onReturnValue(token: ReturnValueToken) {
    // Do nothing
  }

  onDoneProc(token: DoneProcToken) {
    // Do nothing
  }

  onDoneInProc(token: DoneInProcToken) {
    // Do nothing
  }

  onDone(token: DoneToken) {
    // Do nothing
  }

  onResetConnection(token: ResetConnectionEnvChangeToken) {
    this.connection.emit('resetConnection');
  }
}

/**
 * A handler for tokens received in the response message to a Login7 message.
 */
export class Login7TokenHandler extends TokenHandler {
  declare connection: Connection;

  declare fedAuthInfoToken: FedAuthInfoToken | undefined;
  declare routingData: { server: string, port: number, instance: string } | undefined;

  declare loginAckReceived: boolean;

  declare loginError: ConnectionError | undefined;

  constructor(connection: Connection) {
    super();
    this.loginAckReceived = false;
    this.connection = connection;
    this.loginError = undefined;
  }

  onInfoMessage(token: InfoMessageToken) {
    this.connection.emit('infoMessage', token);
  }

  onErrorMessage(token: ErrorMessageToken) {
    this.connection.emit('errorMessage', token);

    const error = new ConnectionError(token.message, 'ELOGIN');

    const isLoginErrorTransient = this.connection.transientErrorLookup.isTransientError(token.number);
    if (isLoginErrorTransient && this.connection.curTransientRetryCount !== this.connection.config.options.maxRetriesOnTransientErrors) {
      error.isTransient = true;
    }

    this.loginError = error;
  }

  onSSPI(token: SSPIToken) {
    if (token.ntlmpacket) {
      this.connection.ntlmpacket = token.ntlmpacket;
      this.connection.ntlmpacketBuffer = token.ntlmpacketBuffer;
    }
  }

  onDatabaseChange(token: DatabaseEnvChangeToken) {
    this.connection.emit('databaseChange', token.newValue);
  }

  onDatabaseMirroringPartner(token: DatabaseMirroringPartnerEnvChangeToken) {
    this.connection.emit('databaseMirroringPartner', token.newValue);
  }

  onLanguageChange(token: LanguageEnvChangeToken) {
    this.connection.emit('languageChange', token.newValue);
  }

  onCharsetChange(token: CharsetEnvChangeToken) {
    this.connection.emit('charsetChange', token.newValue);
  }

  onSqlCollationChange(token: CollationChangeToken) {
    this.connection.databaseCollation = token.newValue;
  }

  onFedAuthInfo(token: FedAuthInfoToken) {
    this.fedAuthInfoToken = token;
  }

  onFeatureExtAck(token: FeatureExtAckToken) {
    const { authentication } = this.connection.config;

    if (token.vectorSupport !== undefined) {
      const version = token.vectorSupport.length === 1 ? token.vectorSupport[0] : 0;

      if (version >= 1 && version <= this.connection.loginVectorSupportVersion) {
        this.connection.vectorSupportVersion = version;
      } else {
        // The server acknowledged vector support that was not requested, or
        // a version this client did not offer: values it would send in that
        // version's format can not be parsed safely.
        this.loginError = new ConnectionError('Received invalid vector support acknowledgement', 'EVECTORSUPPORT');
        // FEATUREEXTACK follows LOGINACK, and the login is only failed with
        // `loginError` if no LOGINACK was received.
        this.loginAckReceived = false;
        return;
      }
    }

    if (authentication.type === 'azure-active-directory-password' || authentication.type === 'azure-active-directory-access-token' || authentication.type === 'azure-active-directory-msi-vm' || authentication.type === 'azure-active-directory-msi-app-service' || authentication.type === 'azure-active-directory-service-principal-secret' || authentication.type === 'azure-active-directory-default') {
      if (token.fedAuth === undefined) {
        this.loginError = new ConnectionError('Did not receive Active Directory authentication acknowledgement');
      } else if (token.fedAuth.length !== 0) {
        this.loginError = new ConnectionError(`Active Directory authentication acknowledgment for ${authentication.type} authentication method includes extra data`);
      }
    } else if (token.fedAuth === undefined && token.utf8Support === undefined && token.vectorSupport === undefined && token.columnEncryptionVersion === undefined) {
      this.loginError = new ConnectionError('Received acknowledgement for unknown feature');
    } else if (token.fedAuth) {
      this.loginError = new ConnectionError('Did not request Active Directory authentication, but received the acknowledgment');
    }

    if (token.columnEncryptionVersion !== undefined && this.connection.config.options.columnEncryption !== undefined) {
      // The server acknowledges the version it is going to use: the one
      // that was asked for, or an earlier one. There is no earlier one, and
      // a later one would come with data that is not known how to read, so
      // the connection is only made use of for the version asked for.
      this.connection.serverColumnEncryptionVersion = token.columnEncryptionVersion;

      // From here on, the server sends encryption metadata along with the
      // metadata of columns and return values.
      if (token.columnEncryptionVersion === COLUMN_ENCRYPTION_VERSION) {
        this.connection.config.options.serverSupportsColumnEncryption = true;
      }
    }
  }

  onLoginAck(token: LoginAckToken) {
    if (!token.tdsVersion) {
      // unsupported TDS version
      this.loginError = new ConnectionError('Server responded with unknown TDS version.', 'ETDS');
      return;
    }

    if (!token.interface) {
      // unsupported interface
      this.loginError = new ConnectionError('Server responded with unsupported interface.', 'EINTERFACENOTSUPP');
      return;
    }

    // use negotiated version
    this.connection.config.options.tdsVersion = token.tdsVersion;

    if (token.tdsVersion < '7_2') {
      tds71DeprecationWarning.emit();
    }

    this.loginAckReceived = true;
  }

  onRoutingChange(token: RoutingEnvChangeToken) {
    // Splits instance name attached to the redirect url. E.g., redirect.db.net\instance1 --> [redirect.db.net, instance1]
    const [ server, instance ] = token.newValue.server.split('\\');

    this.routingData = {
      server, port: token.newValue.port, instance
    };
  }

  onDoneInProc(token: DoneInProcToken) {
    // Do nothing
  }

  onDone(token: DoneToken) {
    // Do nothing
  }

  onPacketSizeChange(token: PacketSizeEnvChangeToken) {
    this.connection.messageIo.packetSize(token.newValue);
  }
}

/**
 * A handler for tokens received in the response message to a RPC Request,
 * a SQL Batch Request, a Bulk Load BCP Request or a Transaction Manager Request.
 */
export class RequestTokenHandler extends TokenHandler {
  declare connection: Connection;
  declare request: Request | BulkLoad;
  declare errors: RequestError[];

  // The keys that the encrypted columns of the current result set are
  // decrypted with.
  declare columnEncryptionKeys: ColumnEncryptionKeyInfo[] | undefined;

  // Set if the current result set could not be decrypted. Its remaining
  // rows are not passed on.
  declare decryptionFailed: boolean;

  constructor(connection: Connection, request: Request | BulkLoad) {
    super();

    this.connection = connection;
    this.request = request;
    this.errors = [];

    this.columnEncryptionKeys = undefined;
    this.decryptionFailed = false;
  }

  addError(error: RequestError) {
    this.errors.push(error);
    this.request.error = error;
    if (this.request instanceof Request && this.errors.length > 1) {
      this.request.error = new AggregateError(this.errors);
    }
  }

  onInfoMessage(token: InfoMessageToken) {
    this.connection.emit('infoMessage', token);
  }

  onErrorMessage(token: ErrorMessageToken) {
    this.connection.emit('errorMessage', token);

    if (!this.request.canceled) {
      const error = new RequestError(token.message, 'EREQUEST');

      error.number = token.number;
      error.state = token.state;
      error.class = token.class;
      error.serverName = token.serverName;
      error.procName = token.procName;
      error.lineNumber = token.lineNumber;
      this.addError(error);

      // The server might have rejected how the parameters were encrypted,
      // which is no longer how it expects them to be.
      if (this.request instanceof Request) {
        this.connection.forgetParameterEncryptionMetadata(this.request);
      }
    }
  }

  onDatabaseChange(token: DatabaseEnvChangeToken) {
    // The statements whose parameter encryption metadata is cached refer
    // to the objects of the previous database.
    this.connection.parameterEncryptionCache?.clear();

    this.connection.emit('databaseChange', token.newValue);
  }

  onLanguageChange(token: LanguageEnvChangeToken) {
    this.connection.emit('languageChange', token.newValue);
  }

  onCharsetChange(token: CharsetEnvChangeToken) {
    this.connection.emit('charsetChange', token.newValue);
  }

  onSqlCollationChange(token: CollationChangeToken) {
    this.connection.databaseCollation = token.newValue;
  }

  onPacketSizeChange(token: PacketSizeEnvChangeToken) {
    this.connection.messageIo.packetSize(token.newValue);
  }

  onBeginTransaction(token: BeginTransactionEnvChangeToken) {
    this.connection.transactionDescriptors.push(token.newValue);
    this.connection.inTransaction = true;
  }

  onCommitTransaction(token: CommitTransactionEnvChangeToken) {
    this.connection.transactionDescriptors.length = 1;
    this.connection.inTransaction = false;
  }

  onRollbackTransaction(token: RollbackTransactionEnvChangeToken) {
    this.connection.transactionDescriptors.length = 1;
    // An outermost transaction was rolled back. Reset the transaction counter
    this.connection.inTransaction = false;
    this.connection.emit('rollbackTransaction');
  }

  onColMetadata(token: ColMetadataToken) {
    if (!this.request.canceled) {
      if (this.connection.config.options.useColumnNames) {
        const columns: { [key: string]: ColumnMetadata } = Object.create(null);

        for (let j = 0, len = token.columns.length; j < len; j++) {
          const col = token.columns[j];
          if (columns[col.colName] == null) {
            columns[col.colName] = col;
          }
        }

        this.request.emit('columnMetadata', columns);
      } else {
        this.request.emit('columnMetadata', token.columns);
      }
    }

    this.releaseColumnEncryptionCiphers();

    this.columnEncryptionKeys = token.columnEncryptionKeys;
    this.decryptionFailed = false;

    // The rows of encrypted columns can only be decrypted once the column
    // encryption keys are available, which might involve a key store.
    if (token.columnEncryptionKeys !== undefined && !this.request.canceled) {
      return this.loadColumnEncryptionKeys(token);
    }
  }

  loadColumnEncryptionKeys(token: ColMetadataToken): void | Promise<void> {
    let loading;
    try {
      for (const { cryptoMetadata } of token.columns) {
        if (cryptoMetadata !== undefined) {
          assertSupportedEncryption(cryptoMetadata);
        }
      }

      loading = loadColumnEncryptionKeys(token.columnEncryptionKeys!, this.connection.config.options.columnEncryption!);
    } catch (error: any) {
      return this.onDecryptionError(error);
    }

    if (loading instanceof Map) {
      return this.useColumnEncryptionCiphers(loading);
    }

    // A key store is being accessed, which takes time - during which the
    // request might be canceled, or fail along with its connection.
    //
    // The request timeout ended when the response started to arrive, as it
    // does for any response that stalls. What bounds this wait is a
    // cancellation, e.g. via the abort signal the request was executed with.
    const request = this.request;

    return new Promise((resolve, reject) => {
      // The rows of a canceled request are not passed on, so the rest of
      // its response is read without waiting for the keys.
      let canceled = false;
      const onCancel = () => {
        canceled = true;
        resolve();
      };
      request.once('cancel', onCancel);

      const onLoaded = (error: Error | undefined, ciphers?: ColumnEncryptionCiphers) => {
        if (canceled) {
          return;
        }

        request.removeListener('cancel', onCancel);

        // The request failed in the meantime, as its connection was closed
        // or lost: nobody is waiting for the rest of its response.
        if (this.connection.request !== request) {
          return reject(new Error('The request is not in progress anymore.'));
        }

        if (error !== undefined) {
          this.onDecryptionError(error);
        } else {
          this.useColumnEncryptionCiphers(ciphers!);
        }

        resolve();
      };

      loading.then((ciphers) => onLoaded(undefined, ciphers), onLoaded);
    });
  }

  /**
   * Makes the ciphers available that the values of the current result set
   * are decrypted with as its rows are parsed.
   */
  useColumnEncryptionCiphers(ciphers: ColumnEncryptionCiphers) {
    useCiphers(this.request, ciphers);
  }

  /**
   * Lets go of the ciphers of the current result set, whose rows were all
   * read.
   */
  releaseColumnEncryptionCiphers() {
    releaseCiphers(this.request);
    this.columnEncryptionKeys = undefined;
  }

  /**
   * Fails the request, as (some of) the values of the current result set
   * can not be decrypted. The rest of the response is still read.
   */
  onDecryptionError(error: Error) {
    this.decryptionFailed = true;

    if (!this.request.canceled) {
      this.addError(new RequestError(`Failed to decrypt the values of an encrypted column: ${error.message}`, 'ECOLUMNENCRYPTION', { cause: error }));
    }
  }

  onTabName(token: TabNameToken) {
    if (!this.request.canceled) {
      this.request.emit('tabName', token.tableNames);
    }
  }

  onColInfo(token: ColInfoToken) {
    if (!this.request.canceled) {
      this.request.emit('colInfo', token.columns);
    }
  }

  onOrder(token: OrderToken) {
    if (!this.request.canceled) {
      this.request.emit('order', token.orderColumns);
    }
  }

  /**
   * Whether the rows of the current result set can be passed on: their
   * values were decrypted, if they are encrypted. The request is failed if
   * a value could not be decrypted.
   */
  rowsDecrypted(): boolean {
    if (this.columnEncryptionKeys !== undefined && !this.decryptionFailed) {
      for (const key of this.columnEncryptionKeys) {
        const error = keyStateOf(key)?.error;
        if (error !== undefined) {
          this.onDecryptionError(error);
          break;
        }
      }
    }

    return !this.decryptionFailed;
  }

  onRow(token: RowToken | NBCRowToken) {
    if (!this.request.canceled && this.rowsDecrypted()) {
      if (this.connection.config.options.rowCollectionOnRequestCompletion) {
        this.request.rows!.push(token.columns);
      }

      if (this.connection.config.options.rowCollectionOnDone) {
        this.request.rst!.push(token.columns);
      }

      this.request.emit('row', token.columns);
    }
  }

  onReturnStatus(token: ReturnStatusToken) {
    if (!this.request.canceled) {
      // Keep value for passing in 'doneProc' event.
      this.connection.procReturnStatusValue = token.value;
    }
  }

  onReturnValue(token: ReturnValueToken) {
    if (!this.request.canceled) {
      // The response to `sp_prepare` returns the prepared statement's handle.
      if (this.request instanceof Request && this.request.preparing) {
        if (token.paramName === 'handle') {
          this.request.handle = token.value as number;
        } else {
          this.request.error = new RequestError(`Tedious > Unexpected output parameter ${token.paramName} from sp_prepare`);
        }
      }

      // An encrypted return value is the value of an output parameter,
      // encrypted with the key that the parameter was encrypted with.
      if (token.metadata.cryptoMetadata !== undefined && token.value !== null) {
        try {
          token.value = this.decryptReturnValue(token);
        } catch (error: any) {
          this.addError(new RequestError(`Failed to decrypt the value of the output parameter "${token.paramName}": ${error.message}`, 'ECOLUMNENCRYPTION', { cause: error }));
          return;
        }
      }

      this.request.emit('returnValue', token.paramName, token.value, token.metadata);
    }
  }

  decryptReturnValue(token: ReturnValueToken): unknown {
    const cipher = this.request instanceof Request ? this.request.parameterEncryption?.ciphers.get(token.paramName) : undefined;
    if (cipher === undefined) {
      throw new Error('The parameter was not encrypted.');
    }

    return decryptValue(token.value as Buffer, token.metadata, cipher, this.connection.config.options);
  }

  onDoneProc(token: DoneProcToken) {
    this.releaseColumnEncryptionCiphers();

    if (!this.request.canceled) {
      if (token.sqlError && !this.request.error) {
        // check if the DONE_ERROR flags was set, but an ERROR token was not sent.
        this.request.error = new RequestError('An unknown error has occurred.', 'UNKNOWN');
      }

      this.request.emit('doneProc', token.rowCount, token.more, this.connection.procReturnStatusValue, this.request.rst);

      this.connection.procReturnStatusValue = undefined;

      if (token.rowCount !== undefined) {
        this.request.rowCount! += token.rowCount;
      }

      if (this.connection.config.options.rowCollectionOnDone) {
        this.request.rst = [];
      }
    }
  }

  onDoneInProc(token: DoneInProcToken) {
    this.releaseColumnEncryptionCiphers();

    if (!this.request.canceled) {
      this.request.emit('doneInProc', token.rowCount, token.more, this.request.rst);

      if (token.rowCount !== undefined) {
        this.request.rowCount! += token.rowCount;
      }

      if (this.connection.config.options.rowCollectionOnDone) {
        this.request.rst = [];
      }
    }
  }

  onDone(token: DoneToken) {
    this.releaseColumnEncryptionCiphers();

    if (!this.request.canceled) {
      if (token.sqlError && !this.request.error) {
        // check if the DONE_ERROR flags was set, but an ERROR token was not sent.
        this.request.error = new RequestError('An unknown error has occurred.', 'UNKNOWN');
      }

      this.request.emit('done', token.rowCount, token.more, this.request.rst);

      if (token.rowCount !== undefined) {
        this.request.rowCount! += token.rowCount;
      }

      if (this.connection.config.options.rowCollectionOnDone) {
        this.request.rst = [];
      }
    }
  }

  onResetConnection(token: ResetConnectionEnvChangeToken) {
    this.connection.parameterEncryptionCache?.clear();

    this.connection.emit('resetConnection');
  }
}

/**
 * A handler for the attention acknowledgement message.
 *
 * This message only contains a `DONE` token that acknowledges
 * that the attention message was received by the server.
 */
export class AttentionTokenHandler extends TokenHandler {
  declare connection: Connection;
  declare request: Request | BulkLoad;

  /**
   * Returns whether an attention acknowledgement was received.
   */
  declare attentionReceived: boolean;

  constructor(connection: Connection, request: Request | BulkLoad) {
    super();

    this.connection = connection;
    this.request = request;

    this.attentionReceived = false;
  }

  onDone(token: DoneToken) {
    if (token.attention) {
      this.attentionReceived = true;
    }
  }
}
