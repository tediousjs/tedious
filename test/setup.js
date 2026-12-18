if (typeof globalThis.Temporal === 'undefined') {
  require('temporal-polyfill/full/global');
}

require('@babel/register')({
  extensions: ['.js', '.ts'],
  plugins: [ 'istanbul' ]
});
