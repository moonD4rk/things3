/** fixturePath is the Things database the tests read: a real one, built by the Go test suite. */
export const fixturePath = new URL("../../../testdata/main.sqlite", import.meta.url).pathname;
