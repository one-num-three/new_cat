"""Export and cross-check the Strap-Halo EVT-A PCB and top-SMT files for JLCPCB."""

import argparse
from collections import defaultdict
import csv
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

import pcbnew as pcb

from generate_strap_halo_schematic import DIRECTORY, PROJECT
from verify_strap_halo import run_checks

GERBER_LAYERS = ('F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu', 'F.Mask', 'B.Mask', 'F.SilkS', 'F.Paste', 'Edge.Cuts')
PACKAGE = 'Strap-Halo-EVT-A'


def order(ref):
    prefix, number = re.fullmatch(r'([A-Z]+)(\d+)', ref).groups()
    return prefix, int(number)


def write_csv(path, header, rows):
    with path.open('w', newline='', encoding='utf-8') as destination:
        writer = csv.writer(destination)
        writer.writerow(header)
        writer.writerows(rows)


def smt_files(directory, target, pos_file, board):
    components = json.loads((directory / 'components.json').read_text(encoding='utf-8'))['parts']
    fitted = {ref: item for ref, item in components.items() if item['assembly']}
    footprints = {fp.GetReference(): fp for fp in board.GetFootprints()}
    groups = defaultdict(list)
    for ref in sorted(fitted, key=order):
        item = fitted[ref]
        number = item['lcsc']
        field = footprints[ref].GetField('LCSC')
        if not re.fullmatch(r'C\d+', number or '') or field is None or field.GetText() != number:
            raise ValueError(f'Missing or inconsistent assembly number for {ref}')
        groups[item['value'], item['footprint'], number].append(ref)
    with pos_file.open(newline='', encoding='utf-8-sig') as positions:
        entries = list(csv.DictReader(positions))
    if len(entries) != len(fitted) or {entry['Ref'] for entry in entries} != fitted.keys():
        raise ValueError('BOM and CPL references differ')
    origin = board.GetDesignSettings().GetAuxOrigin()
    assembly = []
    for entry in sorted(entries, key=lambda row: order(row['Ref'])):
        ref = entry['Ref']
        if entry['Side'] != 'top' or entry['Val'] != fitted[ref]['value']:
            raise ValueError(f'Unexpected assembly side or value for {ref}')
        x, y = float(entry['PosX']), float(entry['PosY'])
        if ref == 'U1':
            # The MINI-1 land pattern is anchored in its pad field. The
            # symmetrical mechanical courtyard follows the actual module body.
            shape = footprints[ref].GetCourtyard(pcb.F_Cu).BBox()
            x = pcb.ToMM((shape.GetX() + shape.GetRight()) // 2 - origin.x)
            y = pcb.ToMM(origin.y - (shape.GetY() + shape.GetBottom()) // 2)
        if not (0 < x < 28.4 and 0 < y < 35.4):
            raise ValueError(f'CPL centre outside the board datum for {ref}')
        rotation = float(entry['Rot']) % 360
        assembly.append((ref, f'{x:.4f}', f'{y:.4f}', 'Top', f'{rotation:g}'))
    write_csv(target / f'{PACKAGE}-BOM.csv', ('Comment', 'Designator', 'Footprint', 'LCSC Part #', 'Quantity'),
              [(value, ','.join(refs), footprint, number, len(refs))
               for (value, footprint, number), refs in groups.items()])
    write_csv(target / f'{PACKAGE}-CPL.csv', ('Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation'), assembly)
    return {'bom_groups': len(groups), 'top_smt_positions': len(assembly), 'bottom_smt_positions': 0}


def open_text(path):
    return path.read_text(encoding='utf-8-sig')


def release_hash(path):
    data = path.read_bytes()
    if path.suffix not in ('.pdf', '.zip'):
        data = data.replace(b'\r\n', b'\n')
    return sha256(data).hexdigest()


def verify_plot(plot, board):
    output = {}
    for layer in GERBER_LAYERS:
        suffix = 'F_Silkscreen' if layer == 'F.SilkS' else layer.replace('.', '_')
        files = list(plot.glob(f'{PROJECT}-{suffix}.*'))
        if len(files) != 1 or not open_text(files[0]).rstrip().endswith('M02*'):
            raise ValueError(f'Missing or incomplete Gerber for {layer}')
        output[layer] = files[0].name
    edge = open_text(plot / output['Edge.Cuts'])
    fmt = re.search(r'%FSLA[X](\d)(\d)Y\d\d\*%', edge)
    if not fmt or '%MOMM*%' not in edge:
        raise ValueError('Unexpected outline Gerber format')
    axes = ('X', 'Y')
    coordinates = [[int(n) / 10 ** int(fmt[2])
                    for n in re.findall(rf'(?m)^(?:X-?\d+)?{axis}(-?\d+)(?:[YIJ]-?\d+)*D0[12]\*$', edge)]
                   for axis in axes]
    span = [round(max(axis) - min(axis), 4) for axis in coordinates]
    origin = [round(min(axis), 4) for axis in coordinates]
    if span != [28.4, 35.4] or origin != [0.0, 0.0]:
        raise ValueError(f'Outline coordinates differ from the CAD datum: {span}, {origin}')
    drill = next(plot.glob('*-PTH.drl'))
    plated = len(re.findall(r'(?m)^X-?[\d.]+Y-?[\d.]+', open_text(drill)))
    pad_holes = sum(bool(pad.GetDrillSize().x) for fp in board.GetFootprints() for pad in fp.Pads())
    native_vias = sum(isinstance(track, pcb.PCB_VIA) for track in board.GetTracks())
    if not plated or plated != native_vias + pad_holes:
        raise ValueError(f'Plated drill hit count differs from native board: {plated}')
    return {'plot_layers': output, 'outline_mm': span, 'plated_drill_hits': plated}


def build(cli, directory, output, review):
    board_path = directory / f'{PROJECT}.kicad_pcb'
    board = pcb.LoadBoard(str(board_path))
    audit, erc, drc = run_checks(cli, directory, board)
    review.mkdir(parents=True, exist_ok=True)
    for name, data in (('audit', audit), ('erc', erc), ('drc', drc)):
        (review / f'{name}.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    if not audit['eda_checks_pass']:
        raise SystemExit('Fab export requires passing KiCad, connectivity and pinout checks')

    source_hashes = {p.name: release_hash(p)
                     for p in (board_path, board_path.with_suffix('.kicad_sch'),
                               board_path.with_suffix('.kicad_pro'), board_path.with_suffix('.kicad_dru'),
                               directory / 'components.json')}
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='strap-fab-', dir=output.parent) as scratch:
        tmp = Path(scratch)
        plot = tmp / 'gerber'
        plot.mkdir()
        result = tmp / 'release'
        result.mkdir()
        pos = tmp / 'native-pos.csv'
        def export(kind, *args):
            subprocess.run([str(cli), 'pcb', 'export', kind, *map(str, args), str(board_path)], check=True)
        export('gerbers', '--layers', ','.join(GERBER_LAYERS), '--subtract-soldermask',
               '--use-drill-file-origin', '-o', plot)
        export('drill', '--drill-origin', 'plot', '--excellon-units', 'mm', '--excellon-separate-th', '-o', plot)
        export('pos', '--side', 'front', '--format', 'csv', '--units', 'mm', '--use-drill-file-origin',
               '--smd-only', '--exclude-dnp', '-o', pos)
        export('pdf', '--layers', 'F.Fab,Edge.Cuts', '--mode-single', '--sketch-pads-on-fab-layers',
               '--exclude-value', '--scale', '4.5', '--black-and-white',
               '-o', result / f'{PACKAGE}-Assembly-Top.pdf')
        production = verify_plot(plot, board)
        production.update(smt_files(directory, result, pos, board))
        with ZipFile(result / f'{PACKAGE}-Gerber.zip', 'w', ZIP_DEFLATED) as archive:
            for path in sorted(plot.iterdir()):
                archive.write(path, path.name)
        with ZipFile(result / f'{PACKAGE}-Gerber.zip') as archive:
            if archive.testzip():
                raise ValueError('Gerber ZIP CRC check failed')
        shutil.copy2(directory / 'FAB-NOTES.md', result / 'FAB-NOTES.md')
        report = {'production': production, 'kicad': audit['kicad'], 'eda_checks_pass': True,
                  'text_hash_line_endings': 'LF',
                  'source_sha256': source_hashes,
                  'artifact_sha256': {p.name: release_hash(p) for p in sorted(result.iterdir())}}
        (result / 'release-audit.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        output.mkdir(parents=True, exist_ok=True)
        for path in result.iterdir():
            shutil.copy2(path, output / path.name)
    print(f"{production['bom_groups']} BOM groups; {production['top_smt_positions']} placements; "
          f"{production['plated_drill_hits']} plated holes; all design and export checks passed.")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cli', type=Path, required=True)
    parser.add_argument('--project', type=Path, default=DIRECTORY)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--review', type=Path, required=True)
    args = parser.parse_args()
    build(args.cli.resolve(), args.project.resolve(), args.out.resolve(), args.review.resolve())
