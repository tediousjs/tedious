import { type DataType } from '../data-type';
import DateTimeN from './datetimen';
import { resolveTemporal, writeLegacyTemporal } from './temporal';

const TYPE_INFO = Buffer.from([DateTimeN.id, 0x08]);

const DateTime: DataType = {
  id: 0x3D,
  type: 'DATETIME',
  name: 'DateTime',

  declaration: function() {
    return 'datetime';
  },

  writeTypeInfo(buffer) {
    buffer.writeBuffer(TYPE_INFO);
  },

  writeValue(buffer, parameter) {
    writeLegacyTemporal(buffer, parameter, 'DateTime');
  },

  // TODO: type 'any' needs to be revisited.
  validate(value: unknown) {
    return resolveTemporal('DateTime', value).value;
  }
};

export default DateTime;
module.exports = DateTime;
