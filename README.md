# AMARRES · app web v0 (prueba local)

**Cómo abrirla:** doble clic en `index.html` (mejor con Chrome o Safari). No hace falta instalar nada.

**Qué es:** una primera versión para probar y enseñar el flujo con datos de ejemplo. Tiene tres vistas:

- **Oficina:** panel del mes con plano de pantalanes, barcos (alta, edición e importación desde Excel en CSV), calendario (planifica dos revisiones por barco y mes, agrupadas por pantalán y repartidas entre revisores), incidencias, presupuestos pedidos, facturación del mes (exportable a CSV) y ajustes (días de revisión, precios de prueba, revisores, puntos de revisión, plano en imagen y copia de seguridad).
- **Revisor:** ruta del día con plano y pendientes resaltados; en cada barco, los puntos con cuatro estados (sin anomalías visibles / incidencia / no comprobado / acceso no disponible), fotos con hora, botón «No pude entrar» y cierre que no deja dar por buena una revisión incompleta.
- **Propietario:** sus informes con fotos, estados y aviso legal, y un botón para pedir presupuesto al taller del puerto.

**Límites de esta versión (v0):**

- Los datos y fotos se guardan **solo en el navegador donde se abre**. El revisor en su móvil y la oficina en el ordenador no comparten datos todavía. Eso llega con la versión en la nube.
- No envía informes por WhatsApp ni correo, no cobra y no tiene usuarios con contraseña.
- Una web no puede bloquear del todo la galería del móvil: la app rechaza fotos que no se acaban de hacer (más de 3 minutos), pero no es infalible.
- Precios: de prueba y editables en Ajustes. La cuota del puerto a AMARRES no se calcula.

## Versión en la nube (preparada, pendiente de activar)

Cuatro perfiles, con permisos comprobados en la base de datos (no solo en la pantalla):

- **Administrador (AMARRES):** ve todos los puertos con sus cifras, crea puertos y entra en cualquiera.
- **Oficina del puerto:** todo lo de su puerto, y da acceso a revisores, otros de oficina y propietarios.
- **Revisor:** solo la ruta y las revisiones de su puerto.
- **Propietario:** solo sus barcos y sus informes (puede tener barcos en varios puertos). Solo lectura; puede pedir presupuesto.

Además, cada informe tiene un enlace privado que el propietario abre sin cuenta (para enviarlo por WhatsApp).

Datos compartidos entre móviles y oficina; fotos en la nube (sin cobertura se guardan en el móvil y se suben después).

Para activarla:
1. Crear el proyecto en Supabase (región UE) y ejecutar `supabase/schema.sql` en su SQL Editor.
2. Poner la Project URL y la clave «anon public» en `config.js`.
3. Crear tu cuenta desde la app y hacerte administrador con la línea del final de `schema.sql`.
4. Publicar la carpeta en una dirección web para abrirla desde cualquier móvil.

Simplificaciones del piloto, a revisar antes de crecer: fotos en carpeta pública con nombres imposibles de adivinar; datos de cada puerto guardados como documentos JSON (cómodo para cambiar rápido; con muchos puertos convendrá pasar a tablas separadas).

## Novedades (19-dic-2026) · preparación del piloto

- **Niveles de revisión** que elige el propietario: **Básica** (desde el muelle) y **Completa** (subiendo a bordo, solo exterior: todas las amarras, costado exterior y cubierta). Para la Completa, el propietario **autoriza subir a bordo en la app** (queda guardado quién y cuándo, y puede retirarla). Sin autorización, se revisa desde el muelle. El revisor ve en la ruta el nivel y los puntos de cada barco.
- **Normas que impone la app:** botón «Empezar revisión» (guarda hora y ubicación de inicio); foto obligatoria en cada punto, hecha con la cámara, con hora y ubicación; no se puede cerrar con puntos sin revisar; el informe muestra hora de inicio, fin y duración.
- **Revisores:** foto y nombre del revisor en el informe («Revisado por…»). El propietario valora cada informe de 1 a 5 estrellas con comentario opcional. Las notas solo las ve la oficina (pestaña Revisores, con resumen por revisor); los revisores no.
- **Altas de propietarios** por enlace o QR del puerto (pestaña Altas, con cartel imprimible). Se cruzan con la lista de atraques por número de atraque y matrícula; lo que no cuadra se marca «Revisar». La oficina aprueba.
- **Importar la lista de atraques** desde Excel guardado como CSV, reconociendo las columnas por su título. Si no cuadra, el barco queda marcado «Revisar» sin pisar datos.
- Tras este cambio hay que volver a ejecutar `supabase/schema.sql` entero en Supabase.
