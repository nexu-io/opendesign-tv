export const DEFAULT_SDCPP_ENDPOINT = 'http://127.0.0.1:1234';

export async function probeSdcppService(fetchJson, findBinaryOnPath) {
  const [capRes, statusRes] = await Promise.all([
    fetchJson(`${DEFAULT_SDCPP_ENDPOINT}/sdcpp/v1/capabilities`),
    fetchJson(`${DEFAULT_SDCPP_ENDPOINT}/sdcpp/v1/models/status`),
  ]);

  const capOk =
    capRes.ok &&
    capRes.data &&
    typeof capRes.data === 'object' &&
    ('model' in capRes.data || 'runtime' in capRes.data || 'generation_features' in capRes.data);
  const authRequired = capRes.status === 401 || capRes.status === 403;
  const running = Boolean(capOk || authRequired);
  const binaryPath = findBinaryOnPath(['sd-server', 'sd-server.exe', 'sd-cli', 'sd-cli.exe']);

  let detail;
  if (running) {
    const recipe =
      statusRes.data?.recipe ||
      capRes.data?.runtime?.recipe ||
      capRes.data?.model?.name ||
      capRes.data?.model?.architecture;
    detail = recipe
      ? `GGUF server active (${recipe})`
      : authRequired
        ? 'sd-server responding on :1234 (API key required)'
        : 'stable-diffusion.cpp server responding on :1234';
  } else {
    detail = binaryPath
      ? `CLI found at ${binaryPath} (run "sd-server --model-dir models" to connect)`
      : 'Not detected on port 1234 (optional GGUF image/video server)';
  }

  return {
    engine: 'sdcpp',
    running,
    installed: running || Boolean(binaryPath),
    ...(running ? { endpoint: DEFAULT_SDCPP_ENDPOINT } : {}),
    ...(binaryPath ? { binaryPath } : {}),
    detail,
  };
}
