// ueblueprint imports Node's crypto when window is absent (a worker); the web global does the same job.
export default globalThis.crypto;
