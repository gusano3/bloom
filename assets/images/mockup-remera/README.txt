MOCKUP 2D - RENDER BASE REMERAS
================================
Blender: 5.3.1
Motor: BLENDER_EEVEE
Resolucion: 1600x2000 (PNG RGBA, Film Transparent=True)
Color Management: View=Standard, Look=None, Exposure=0.0
Camara: type=ORTHO, ortho_scale=0.9143, loc=(0.0, -1.11, 0.0), rot_deg=(90.0, 0.0, 0.0)
Luces:
- key-light: type=AREA, energy=62.0, size=2.799999952316284, color=(1.0, 1.0, 1.0), loc=(1.3, -2.8, 1.4)
- fill-light: type=AREA, energy=22.0, size=3.200000047683716, color=(1.0, 1.0, 1.0), loc=(-1.5, -2.8, 0.7)
- rim-light: type=AREA, energy=10.0, size=2.5999999046325684, color=(1.0, 1.0, 1.0), loc=(0.0, 2.2, 1.2)

Colores (sRGB hex):
- remera-neg.png: #181818
- remera-bla.png: #f2f0eb
- remera-roj.png: #7a2020
- remera-ver.png: #2e3f35
- remera-azu.png: #2a3245

Los renders se usan como base del visor 2D. El sitio les aplica una correccion
de color por canal (configurada en data/remeras.yaml) y compone la estampa con
estos mapas auxiliares.

Mapas auxiliares (alineados pixel a pixel, PNG 8-bit):
- pase-normales-camara.png: Normales en espacio de camara (+X derecha, +Y arriba, +Z hacia camara), mapeadas de [-1, 1] a [0, 1] con (n * 0.5 + 0.5); alfa=0 fuera de la malla.
- pase-profundidad-z.png: Distancia Z desde la camara normalizada en rango near=0.8 m a far=1.6 m (0.0 = near, 1.0 = far); alfa=0 fuera de la malla.

Modelo / Fuente / Licencia: Modelo 3D original creado por el artista para In Bloom. Licencia propia; todos los derechos reservados.
