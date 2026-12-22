module.exports = {
  preset: '@react-native/jest-preset',
  // React Navigation e altre librerie sono pubblicate come moduli ES: vanno convertite come il codice dell'app.
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|@react-navigation|@callstack|@lightninglabs|standard-navigation|nostr-tools|@noble|@scure)/|react-native-|telecomando-)',
  ],
};
