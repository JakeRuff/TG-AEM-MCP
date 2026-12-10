import tls from "node:tls";

/**
 * Trust the operating system's certificate store (macOS keychain, Windows store, Linux OpenSSL
 * paths) in addition to Node's bundled list, the way curl and browsers do. Corporate networks
 * that inspect HTTPS re-sign traffic with their own root certificate, which is in the system store
 * but not in Node's list, so without this every request fails with SELF_SIGNED_CERT_IN_CHAIN.
 *
 * Needs Node 22.19 / 24.5 or newer; on older versions NODE_EXTRA_CA_CERTS still works.
 */
export function trustSystemCertificates(): string {
  if (/^(0|false|no|off)$/i.test(process.env.AEM_MCP_SYSTEM_CA ?? "")) return "off (AEM_MCP_SYSTEM_CA)";
  const t = tls as any;
  if (typeof t.getCACertificates !== "function" || typeof t.setDefaultCACertificates !== "function") {
    return `not supported on Node ${process.version}; use Node 22.19+ or set NODE_EXTRA_CA_CERTS`;
  }
  try {
    const system: string[] = t.getCACertificates("system");
    if (!system.length) return "no system certificates found";
    const current: string[] = t.getCACertificates("default");
    t.setDefaultCACertificates([...new Set([...current, ...system])]);
    return `trusting ${system.length} system certificates`;
  } catch (e: any) {
    return `could not read system certificates: ${e.message}`;
  }
}
