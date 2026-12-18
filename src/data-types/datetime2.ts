import { type DataType } from '../data-type';
import { resolveTemporal, writeTemporal, validateTemporalScale } from './temporal';

const DateTime2: DataType & { resolveScale: NonNullable<DataType['resolveScale']> } = {
  id: 0x2A,
  type: 'DATETIME2N',
  name: 'DateTime2',

  declaration: function(parameter) {
    return 'datetime2(' + (this.resolveScale(parameter)) + ')';
  },

  resolveScale: function(parameter) {
    return validateTemporalScale(parameter.scale === undefined ? 7 : parameter.scale);
  },

  writeTypeInfo(buffer, parameter) {
    buffer.writeUInt8(this.id);
    buffer.writeUInt8(parameter.scale!);
  },

  writeValue(buffer, parameter) {
    writeTemporal(buffer, parameter, 'DateTime2');
  },

  validate(value: unknown) {
    return resolveTemporal('DateTime2', value).value;
  }
};

export default DateTime2;
module.exports = DateTime2;
