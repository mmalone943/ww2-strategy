import './styles.css';
import { App } from './app';

const app = new App(document.getElementById('app')!);
// Exposed for debugging and automated browser tests.
(window as unknown as { app: App }).app = app;
