"""Tapo P110M power control, ported from the workspace tapo-control.py."""

import asyncio

from tapo import ApiClient


def mac(value):
    return value.replace(":", "-").upper()


class IdentityMismatch(Exception):
    pass


class Plug:
    def __init__(self, username, password, ip, expected_mac):
        self.api = ApiClient(username, password, timeout_s=10)
        self.ip = ip
        self.expected_mac = expected_mac

    async def _connect(self):
        device = await self.api.p110(self.ip)
        info = await device.get_device_info()
        # Refuse to touch anything but the registered plug: a DHCP change
        # could otherwise point us at another device.
        if not info.model.startswith("P110M") or mac(info.mac) != mac(self.expected_mac):
            raise IdentityMismatch(f"{self.ip}: {info.model} {info.mac}")
        return device, info

    async def is_on(self):
        _, info = await self._connect()
        return info.device_on

    async def turn_on(self, attempts=6, delay=5):
        for attempt in range(attempts):
            try:
                device, _ = await self._connect()
                await device.on()
                if (await device.get_device_info()).device_on:
                    return True
            except IdentityMismatch:
                raise
            except Exception:  # noqa: BLE001 - network errors vary by firmware
                pass
            if attempt < attempts - 1:
                await asyncio.sleep(delay)
        return False

    async def cycle(self, off_seconds=30):
        device, info = await self._connect()
        if not info.device_on:
            # Already off: just restore power.
            return await self.turn_on()
        await device.off()
        await asyncio.sleep(off_seconds)
        return await self.turn_on()
