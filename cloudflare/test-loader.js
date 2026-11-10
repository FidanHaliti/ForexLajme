export async function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") {
    const mock = "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
    return { url: `data:text/javascript,${encodeURIComponent(mock)}`, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
