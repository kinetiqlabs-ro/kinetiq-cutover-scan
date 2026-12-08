export async function install(session) { logger.info('installing script'); await ScriptTag.create({ session, src: SRC, event: 'onload' }); }
