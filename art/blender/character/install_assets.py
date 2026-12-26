# SPDX-License-Identifier: GPL-3.0-or-later
"""Unpacks MakeHuman's CC0 system assets into the MPFB extension's user data (`npm run characters -- setup` runs it).

Usage: blender -b -noaudio --python-exit-code 1 -P install_assets.py -- <makehuman_system_assets_cc0.zip>
"""
import os
import sys
import zipfile

try:
    from bl_ext.user_default.mpfb.services import AssetService, LocationService
except ImportError:
    sys.exit("install_assets.py: Blender's MPFB extension is not installed or not enabled")

data = LocationService.get_user_data()
if os.path.exists(os.path.join(data, "packs", "makehuman_system_assets.json")):
    print(f"install_assets: already in {data}")
else:
    with zipfile.ZipFile(sys.argv[-1]) as z:
        z.extractall(data)
    AssetService.update_all_asset_lists()
    print(f"install_assets: unpacked into {data}")
