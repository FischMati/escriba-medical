/**
 * En Escriba, MCP, Auto-Export en texto plano, Companion LAN y Granola quedan desactivados por defecto
 * para no exponer la bóveda descifrada a procesos externos/red local ni ofrecer importaciones externas.
 */
export const escribaMcpEnabled = (): boolean => process.env.ESCRIBA_ENABLE_MCP === '1'
export const escribaCompanionEnabled = (): boolean => process.env.ESCRIBA_ENABLE_COMPANION === '1'
export const escribaAutoExportEnabled = (): boolean => process.env.ESCRIBA_ENABLE_AUTO_EXPORT === '1'
export const escribaGranolaEnabled = (): boolean => process.env.ESCRIBA_ENABLE_GRANOLA === '1'
