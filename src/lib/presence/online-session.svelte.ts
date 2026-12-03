/**
 * "Usar la cuadrícula" pressed in modo invisible: online only until the app
 * is closed. Kept in memory on purpose (never saved), so every new start of
 * the app is invisible again.
 */
export const onlineSession = $state({ on: false });
