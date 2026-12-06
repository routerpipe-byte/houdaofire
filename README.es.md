[中文](README.md) | [English](README.en.md) | **Español**

# Houdao Fire（猴岛行动）

Un juego de disparos en primera persona que funciona en el navegador. Three.js + TypeScript. Se puede jugar sin conexión contra bots o montar un servidor propio para jugar en línea.

**Demo en línea: <https://gogogo.houdao.com>**

Los personajes, los brazos en primera persona, las armas, el mapa y las voces de este repositorio se crearon para este proyecto. No contiene recursos de ninguna empresa de videojuegos. Las fuentes están en [CREDITS.md](CREDITS.md).

## Puesta en marcha

Requiere Node 22.12 o posterior.

```
npm ci
npm run dev
```

Abre http://localhost:5190 en el navegador. La interfaz del juego está en chino, inglés y español (añade `?lang=es` o `?lang=en` a la dirección).

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Servidor de desarrollo |
| `npm run build` | Comprueba los tipos y empaqueta en `dist/` |
| `npm run build:solo` | Versión solo sin conexión (sin entrada al modo en línea) en `dist-solo/` |
| `npm test` | Ejecuta las pruebas |
| `npm run ds` | Servidor multijugador dedicado |

## Qué se puede jugar hoy

Un mapa, «Claustro» (Cloister), con los modos duelo a muerte, recompensa, solo cuchillo, solo pistola y carrera de armas. Las reglas de desactivación de bomba, defensa y rescate de rehenes están implementadas y probadas, pero todavía no hay un mapa con zonas de bomba ni puntos de rehenes. Hacer uno es una buena primera contribución.

Los problemas pendientes que las pruebas pueden medir están en [KNOWN_ISSUES.md](KNOWN_ISSUES.md) (en chino).

## Desarrollar con agentes de IA

La mayor parte de este proyecto se hizo junto con agentes de programación de IA, y puedes continuar del mismo modo. **[AGENTS.en.md](AGENTS.en.md) es la guía de desarrollo escrita para agentes de IA** (en inglés; [AGENTS.md](AGENTS.md) es el original en chino, que las herramientas leen automáticamente): cómo hacer personajes, armas, brazos, mapas, objetos, sonidos y modos de juego, qué script usar en cada caso, qué tabla editar y cómo verificar el resultado.

Abre el repositorio con Claude Code, Codex, Cursor o una herramienta similar y di directamente lo que quieres, por ejemplo:

- «Siguiendo AGENTS.md, añade un personaje nuevo al equipo rojo, con impermeable.»
- «Haz un mapa nuevo como se hizo Claustro: un almacén de dos plantas.»
- «Cambia el sonido de la escopeta por uno más apagado.»

Para hacer modelos y voces se necesitan Blender y algunos servicios de generación de pago por uso. Consulta «External tools» en la guía para agentes.

## Contribuir

Consulta [CONTRIBUTING.en.md](CONTRIBUTING.en.md) (en inglés). La regla más importante: **solo recursos limpios**, hechos por ti o con una licencia que permita claramente la redistribución.

Los comentarios del código y los textos de la interfaz están escritos en chino; los textos en inglés y español salen de diccionarios (ver `tools/i18n/README.md`). Se aceptan incidencias y solicitudes de cambios en español o en inglés.

## Licencia

El código está bajo la licencia [MIT](LICENSE). Los recursos están bajo CC BY 4.0; los de terceros conservan su licencia original. Consulta [LICENSE-ASSETS.md](LICENSE-ASSETS.md).
