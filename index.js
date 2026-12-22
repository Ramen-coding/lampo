/**
 * @format
 */

// Numeri casuali del sistema per la crittografia di NWC: va prima di tutto il resto.
import 'react-native-get-random-values';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
