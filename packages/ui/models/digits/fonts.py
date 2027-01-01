"""The typefaces the number reader is trained and tested on: every Arabic face
on Fontsource with Arabic-Indic digits, all under the SIL Open Font License.

    mkdir packs && cd packs && npm pack @fontsource/amiri @fontsource/cairo ...   (the names are in FAMILIES)
    python3 fonts.py packs work        writes work/fonts/*.ttf and work/fonts.json
"""

import glob, io, json, os, sys, tarfile
from fontTools.ttLib import TTFont

FAMILIES = '''alexandria alkalami almarai amiri aref-ruqaa badeen-display baloo-bhaijaan-2 beiruti cairo cairo-play changa
el-messiri fustat gulzar handjet harmattan ibm-plex-sans-arabic jomhuria katibeh kufam lalezar lateef lemonada mada marhey
markazi-text mirza noto-kufi-arabic noto-naskh-arabic noto-nastaliq-urdu noto-sans-arabic noto-sans-arabic-ui
playpen-sans-arabic qahiri rakkas readex-pro reem-kufi rubik ruwudu scheherazade-new tajawal vazirmatn vibes zain'''.split()


def main(packs, work):
    os.makedirs(f'{work}/fonts', exist_ok=True)
    out = {}
    for pack in sorted(glob.glob(f'{packs}/*.tgz')):
        z = tarfile.open(pack)
        for weight in ('400', '700'):
            found = {}
            for script in ('arabic', 'latin'):
                for name in z.getnames():
                    if name.endswith(f'-{script}-{weight}-normal.woff2'):
                        family = name.split('files/')[1].replace(f'-{script}-{weight}-normal.woff2', '')
                        font = TTFont(io.BytesIO(z.extractfile(name).read()))
                        font.flavor = None
                        path = f'fonts/{family}-{weight}{"-latin" if script == "latin" else ""}.ttf'
                        found[script] = (family, path, font)
            if 'arabic' not in found:
                continue
            family, path, font = found['arabic']
            cmap = font.getBestCmap()
            if not all(c in cmap for c in range(0x660, 0x66A)):
                continue
            font.save(f'{work}/{path}')
            out[path] = {'fam': family, 'per': all(c in cmap for c in range(0x6F0, 0x6FA))}
            if 'latin' in found:
                found['latin'][2].save(f'{work}/{found["latin"][1]}')
                out[path]['lat'] = found['latin'][1]
    json.dump(out, open(f'{work}/fonts.json', 'w'), ensure_ascii=False)
    print(len(out), 'faces')


if __name__ == '__main__':
    main(*sys.argv[1:])
