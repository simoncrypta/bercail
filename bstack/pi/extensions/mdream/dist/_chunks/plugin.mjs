const NO_PLUGINS = [];
function createPlugin(plugin) {
	return plugin;
}
function resolvePlugins(plugins) {
	if (!plugins || plugins.length === 0) return NO_PLUGINS;
	const resolved = Array.from({ length: plugins.length });
	for (let index = 0; index < plugins.length; index++) {
		const plugin = plugins[index];
		resolved[index] = typeof plugin === "function" ? plugin() : plugin;
	}
	return resolved;
}
export { createPlugin, resolvePlugins };
