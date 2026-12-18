import { type DataType } from '../data-type';
import { resolveTemporal, writeTemporal } from './temporal';

const TYPE_INFO = Buffer.from([0x28]);

const Date: DataType = {
  id: 0x28,
  type: 'DATEN',
  name: 'Date',

  declaration: function() {
    return 'date';
  },

  writeTypeInfo(buffer) {
    buffer.writeBuffer(TYPE_INFO);
  },

  writeValue(buffer, parameter) {
    writeTemporal(buffer, parameter, 'Date');
  },

  // TODO: value is technically of type 'unknown'.
  validate(value: unknown) {
    return resolveTemporal('Date', value).value;
  }
};

export default Date;
module.exports = Date;
