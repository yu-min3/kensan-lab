#!/bin/bash
# Run as root on sense with the verified UUID of the dedicated /data HDD.
# Requires a mounted, writable ext4 filesystem and its persistent fstab UUID.
set -euo pipefail

die() { echo "$*" >&2; exit 1; }
[[ $# == 1 && $1 =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]] || die "Usage: sudo ./prepare.sh <filesystem-uuid>"
[[ $EUID == 0 && $(hostname -s) == sense ]] || die "Run as root on sense"
uuid=$1

# Pin the mounted filesystem for this transaction. A host unmount during
# preparation must never redirect a write through /data into the OS disk.
exec unshare --mount --propagation private /bin/bash -seu -- "$uuid" <<'PREPARE'
set -o pipefail
uuid=$1
die() { echo "$*" >&2; exit 1; }
[[ $(findmnt --fstab --mountpoint /data -nro SOURCE) == "UUID=$uuid" ]] || die "fstab does not pin /data to this UUID"
[[ $(findmnt --mountpoint /data -nro UUID,FSTYPE) =~ ^${uuid}[[:space:]]+ext4$ ]] || die "/data is missing or the filesystem identity differs"
[[ ,$(findmnt --mountpoint /data -nro OPTIONS), == *,rw,* ]] || die "/data is read-only"
[[ $(stat -c %d /data) != "$(stat -c %d /)" ]] || die "/data resolves to the OS disk"
[[ ! -L /data/longhorn && ! -L /data/longhorn/.sense-prepared ]] || die "Unexpected symlink below /data"
[[ ! -d /data/longhorn || $(stat -c %d /data/longhorn) == "$(stat -c %d /data)" ]] || die "Unexpected nested mount"

# A non-recursive bind of / exposes the *underlying* OS directory, even
# while the HDD is mounted at /data. Leave a regular file there so that
# Longhorn cannot create /data/longhorn/replicas on the OS disk on any boot.
view=$(mktemp -d)
trap 'mountpoint -q "$view" && umount "$view"; rmdir "$view"' EXIT
mount --bind / "$view"
blocker="$view/data/longhorn"
[[ -d "$view/data" && ! -L "$view/data" && ! -L "$blocker" ]] || die "Unexpected OS mountpoint layout"
if [[ ! -e $blocker ]]; then
  (umask 0777; set -C; : > "$blocker")
fi
[[ -f $blocker && ! -s $blocker && $(stat -c %u:%a "$blocker") == 0:0 ]] || die "Existing OS-disk path requires inspection; leaving it intact"

[[ ! -L /etc/kensan-storage ]] || die "Unexpected identity directory symlink"
mkdir -p -m 0755 /data/longhorn /etc/kensan-storage
for file in /etc/kensan-storage/sense-data.uuid /data/longhorn/.sense-prepared; do
  if [[ -e $file || -L $file ]]; then
    [[ -f $file && ! -L $file && $(cat "$file") == "$uuid" ]] || die "Unexpected identity file: $file"
  else
    # Link only completed files into place; a retry after an interrupted write is safe.
    tmp=$(mktemp "${file}.tmp.XXXXXX")
    printf '%s\n' "$uuid" > "$tmp"
    chmod 0444 "$tmp"
    ln "$tmp" "$file"
    unlink "$tmp"
  fi
done
echo "Mount and underlying OS-disk guard verified"
PREPARE
