import { type DataType } from '../data-type';
import { resolveTemporal, writeTemporal, validateTemporalScale } from './temporal';

const DateTimeOffset: DataType & { resolveScale: NonNullable<DataType['resolveScale']> } = {
  id: 0x2B,
  type: 'DATETIMEOFFSETN',
  name: 'DateTimeOffset',
  declaration: function(parameter) {
    return 'datetimeoffset(' + (this.resolveScale(parameter)) + ')';
  },
  resolveScale: function(parameter) {
    return validateTemporalScale(parameter.scale === undefined ? 7 : parameter.scale);
  },

  writeTypeInfo(buffer, parameter) {
    buffer.writeUInt8(this.id);
    buffer.writeUInt8(parameter.scale!);
  },

  writeValue(buffer, parameter) {
    writeTemporal(buffer, parameter, 'DateTimeOffset');
  },

  validate(value: unknown) {
    return resolveTemporal('DateTimeOffset', value).value;
  }
};

export default DateTimeOffset;
module.exports = DateTimeOffset;
