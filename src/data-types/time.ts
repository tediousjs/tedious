import { type DataType } from '../data-type';
import { resolveTemporal, writeTemporal, validateTemporalScale } from './temporal';

const Time: DataType = {
  id: 0x29,
  type: 'TIMEN',
  name: 'Time',

  declaration: function(parameter) {
    return 'time(' + (this.resolveScale!(parameter)) + ')';
  },

  resolveScale: function(parameter) {
    return validateTemporalScale(parameter.scale === undefined ? 7 : parameter.scale);
  },

  writeTypeInfo(buffer, parameter) {
    buffer.writeUInt8(this.id);
    buffer.writeUInt8(parameter.scale!);
  },

  writeValue(buffer, parameter) {
    writeTemporal(buffer, parameter, 'Time');
  },

  validate(value: unknown) {
    return resolveTemporal('Time', value).value;
  }
};

export default Time;
module.exports = Time;
