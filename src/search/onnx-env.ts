import { dlopen } from "bun:ffi";

// Transformers opts out of ONNX telemetry via process.env, but Bun's writes are invisible to native getenv.
// Set it before loading ONNX on macOS, where a pending upload can crash the process during shutdown.
if (process.platform === "darwin") {
  const libc = dlopen("libc.dylib", { setenv: { args: ["cstring", "cstring", "i32"], returns: "i32" } });
  try {
    if (libc.symbols.setenv(Buffer.from("ORT_DISABLE_TELEMETRY\0"), Buffer.from("1\0"), 1)) throw new Error("Could not disable ONNX telemetry");
  } finally {
    libc.close();
  }
}
