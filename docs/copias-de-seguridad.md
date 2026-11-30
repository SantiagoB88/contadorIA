# Copias de seguridad del VPS

Qué se guarda: la base (`/var/lib/contadorsmart/contadorsmart.db`: clientes, usuarios, solicitudes, facturas, etc.) y los archivos subidos (`/var/lib/contadorsmart/storage/`: PDF e imágenes).
No se guardan los secretos (`/etc/contadorsmart/`): anotalos aparte en un lugar seguro (gestor de contraseñas).

## Cómo funciona

- Todos los días a las **03:30 (hora de Argentina)** corre `scripts/backup.mjs` (servicio `contadorsmart-backup`, disparado por `contadorsmart-backup.timer`).
- No hace falta apagar la app: la base se copia con `VACUUM INTO`, que da una copia consistente aunque haya gente usándola.
- Cada copia queda en su carpeta: `/var/backups/contadorsmart/AAAA-MM-DD-HHMM/`. Adentro hay tres archivos:
  - `contadorsmart.db`;
  - `archivos.tar.gz`;
  - `LEEME.txt`, con el resumen.
- Solo el usuario de la app puede leer las copias (contienen datos personales).
- Cada copia se **verifica** al hacerla: control de integridad de SQLite, que tenga el estudio y que el `.tar.gz` se pueda leer. Si algo falla, la copia a medias se borra y el servicio queda en error (se ve en `systemctl status contadorsmart-backup`).
- Se conservan las **últimas 14** (`BACKUP_KEEP` en `deploy/contadorsmart-backup.service`).

**Importante:** estas copias están en el mismo VPS. Si se pierde el VPS, se pierden con él. Por eso, además:
- activá las copias del propio Hostinger (panel del VPS → copias de seguridad o instantáneas);
- de vez en cuando, bajate una copia a tu compu (abajo).

## Instalación (una sola vez, en el VPS como root)

Después de actualizar el código (`git pull`), correr:

```bash
mkdir -p /var/backups/contadorsmart && chown contadorsmart:contadorsmart /var/backups/contadorsmart && chmod 700 /var/backups/contadorsmart
cp /opt/contadorsmart/deploy/contadorsmart-backup.service /opt/contadorsmart/deploy/contadorsmart-backup.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now contadorsmart-backup.timer
```

Probar una copia ahora mismo y ver el resultado:

```bash
systemctl start contadorsmart-backup.service; journalctl -u contadorsmart-backup -n 20 --no-pager
```

Tiene que terminar con una línea `[respaldo] OK /var/backups/contadorsmart/…: 1 estudio(s), N usuario(s), N archivo(s).`

Ver cuándo corre la próxima: `systemctl list-timers contadorsmart-backup.timer`. Ver las copias que hay: `ls /var/backups/contadorsmart`.

## Bajar una copia a tu compu

Desde PowerShell en tu compu, cambiando `IP` por la del VPS y la carpeta por una de las que muestra `ls`:

```powershell
scp -r root@IP:/var/backups/contadorsmart/2026-11-30-0330 .
```

Guardala en un lugar privado: tiene datos de clientes.

## Restaurar una copia

Solo si se rompió algo y hay que volver a un día anterior. **Se pierde lo que se cargó después de esa copia.**
Lo que había no se borra: queda en `/var/lib/contadorsmart/antes-de-restaurar-<fecha>/` por si hay que volver atrás.

```bash
systemctl stop contadorsmart
cd /opt/contadorsmart
node scripts/restaurar-respaldo.mjs 2026-11-30-0330
```

Ese primer paso **no cambia nada**: revisa la copia y dice qué va a hacer. Si está bien:

```bash
node scripts/restaurar-respaldo.mjs 2026-11-30-0330 --confirmar
chown -R contadorsmart:contadorsmart /var/lib/contadorsmart
systemctl start contadorsmart
```

El script no restaura con la app funcionando, y tampoco una copia dañada: elegí otra. Si falla mientras prepara la copia, no toca los datos actuales.

## Probado

En la compu, con una base de prueba aparte (`DATA_DIR` y `BACKUP_DIR` en una carpeta temporal, sin tocar `dev.db`):
- copia con verificación;
- rotación: con `BACKUP_KEEP=2` quedan las 2 últimas;
- una copia dañada se rechaza sin tocar nada;
- restauración: vuelve la base anterior y el PDF borrado, y lo que había queda en `antes-de-restaurar-…`.

El servicio y el timer de systemd **no** se probaron en el VPS (los instala el usuario con los pasos de arriba).
