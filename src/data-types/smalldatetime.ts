import { type DataType } from '../data-type';
import DateTimeN from './datetimen';
import { resolveTemporal, writeLegacyTemporal } from './temporal';


const TYPE_INFO = Buffer.from([DateTimeN.id, 0x04]);

const SmallDateTime: DataType = {
  id: 0x3A,
  type: 'DATETIM4',
  name: 'SmallDateTime',

  declaration: function() {
    return 'smalldatetime';
  },

  writeTypeInfo(buffer) {
    buffer.writeBuffer(TYPE_INFO);
  },

  writeValue(buffer, parameter) {
    writeLegacyTemporal(buffer, parameter, 'SmallDateTime');
  },

  validate(value: unknown) {
    return resolveTemporal('SmallDateTime', value).value;
  }
};

export default SmallDateTime;
module.exports = SmallDateTime;
