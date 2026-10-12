#!/usr/bin/env python3
"""Inspect saved native UEFN UI JSON receipts without any editor connection.

JSON to stdout; exits 0=parsed/no explicit error, 1=error evidence, 2=input error.
No Unreal imports, network, subprocesses, project writes or export-text execution.
"""
import argparse
import json
import re
from pathlib import Path


def split_fields(text):
    """Split an Unreal export struct at commas outside nested/quoted values."""
    text = text.strip()
    if not (text.startswith('(') and text.endswith(')')):
        raise ValueError('Expected parenthesized native export struct')
    items, start, depth, quoted, escaped = [], 1, 0, False, False
    for index, char in enumerate(text[1:-1], 1):
        if quoted:
            if escaped:
                escaped = False
            elif char == '\\':
                escaped = True
            elif char == '"':
                quoted = False
            continue
        if char == '"':
            quoted = True
        elif char == '(':
            depth += 1
        elif char == ')':
            depth -= 1
            if depth < 0:
                raise ValueError('Unbalanced native export struct')
        elif char == ',' and depth == 0:
            items.append(text[start:index])
            start = index + 1
    if quoted or escaped or depth:
        raise ValueError('Unterminated native export value')
    items.append(text[start:-1])
    result = {}
    for item in items:
        if not item.strip():
            continue
        key, separator, value = item.partition('=')
        if not separator or not key.strip():
            raise ValueError('Expected native export key=value')
        key = key.strip()
        if key in result:
            raise ValueError('Duplicate native export property: ' + key)
        result[key] = value.strip()
    return result


def scalar(value):
    if value is None or value == 'None':
        return None
    if value in ('True', 'False'):
        return value == 'True'
    if value.startswith('"'):
        return json.loads(value)
    return value


def members(text):
    return [json.loads(value) for value in re.findall(
        r'MemberName=("(?:\\.|[^"\\])*")', text or '')]


def path_summary(text):
    data = split_fields(text) if text else {}
    return {'widget': scalar(data.get('WidgetName')),
            'members': members(data.get('Paths')),
            'source': scalar(data.get('Source'))}


def pin_summary(exported):
    data = split_fields(exported)
    pin_id = split_fields(data['Id']) if data.get('Id') else {}
    names = [json.loads(value) for value in re.findall(
        r'"(?:\\.|[^"\\])*"', pin_id.get('PinNames', ''))]
    return {'names': names, 'path': path_summary(data.get('Path')),
            'defaultString': scalar(data.get('DefaultString')),
            'defaultText': scalar(data.get('DefaultText')),
            'defaultObject': scalar(data.get('DefaultObject')),
            'status': scalar(data.get('Status'))}


def add_issue(report, severity, code, location, message):
    report['issues'].append({'severity': severity, 'code': code,
                             'location': location, 'message': message})


def inspect_pins(exports, report, location):
    if not isinstance(exports, list) or any(not isinstance(p, str) for p in exports):
        raise ValueError(location + ': saved pins must be a string array')
    result = []
    for index, exported in enumerate(exports):
        pin = pin_summary(exported)
        result.append(pin)
        if pin['status'] is None:
            add_issue(report, 'warning', 'pin_status_missing', location,
                      'Saved pin status is absent; validity is unverified.')
        elif pin['status'] != 'Valid':
            add_issue(report, 'error', 'pin_status_not_valid',
                      location + '/pin/' + str(index),
                      'Native saved pin reports status ' + str(pin['status']) + '.')
    return result


def inspect_bindings(rows, report, asset):
    if not isinstance(rows, list):
        raise ValueError('bindings must be an array')
    for index, row in enumerate(rows):
        if isinstance(row, str):
            exported, pins = row, None
        elif isinstance(row, dict) and isinstance(row.get('binding'), str):
            exported, pins = row['binding'], row.get('savedPins')
        else:
            raise ValueError('Binding row needs export text or a binding string')
        data = split_fields(exported)
        conversion = split_fields(data['Conversion']) if data.get('Conversion') else {}
        source_conversion = scalar(conversion.get('SourceToDestinationConversion'))
        item = {'asset': asset, 'id': scalar(data.get('BindingId')),
                'enabled': scalar(data.get('bEnabled')),
                'compile': scalar(data.get('bCompile')),
                'direction': scalar(data.get('BindingType')),
                'source': path_summary(data.get('SourcePath')),
                'destination': path_summary(data.get('DestinationPath')),
                'sourceToDestinationConversion': source_conversion}
        location = str(asset or 'bindings') + '/binding/' + str(index)
        if pins is not None:
            item['savedPins'] = inspect_pins(pins, report, location)
        elif source_conversion:
            add_issue(report, 'warning', 'conversion_pins_not_captured', location,
                      'Conversion exists but this receipt omits saved pins.')
        if item['enabled'] is False:
            add_issue(report, 'warning', 'binding_disabled', location,
                      'Binding is explicitly disabled; compare with intended contract.')
        if item['compile'] is False:
            add_issue(report, 'warning', 'binding_compile_disabled', location,
                      'Binding compile flag is explicitly false.')
        report['bindings'].append(item)


def audit(document, source):
    if not isinstance(document, dict):
        raise ValueError('Receipt root must be a JSON object')
    report = {'source': source, 'evidenceScope': 'saved receipt only; runtime unverified',
              'bindings': [], 'pinGroups': [], 'actions': [], 'issues': []}
    recognized = False
    if 'bindings' in document:
        inspect_bindings(document['bindings'], report, document.get('asset') or document.get('path'))
        recognized = True
    if 'rows' in document:
        if not isinstance(document['rows'], list):
            raise ValueError('rows must be an array')
        for index, row in enumerate(document['rows']):
            if not isinstance(row, dict):
                raise ValueError('Receipt row must be an object')
            asset = row.get('path') or row.get('asset')
            if 'bindings' in row:
                inspect_bindings(row['bindings'], report, asset)
                recognized = True
            if 'pins' in row:
                groups = row['pins']
                if not isinstance(groups, list):
                    raise ValueError('pins must be an array')
                # Legacy grouped conversion pins; empty arrays retain empty evidence.
                if groups and all(isinstance(pin, str) for pin in groups):
                    groups = [groups]
                for group_index, group in enumerate(groups):
                    report['pinGroups'].append({'asset': asset, 'pins': inspect_pins(
                        group, report, str(asset or index) + '/group/' + str(group_index))})
                recognized = True
            if 'properties' in row:
                props = row['properties']
                if not isinstance(props, dict):
                    raise ValueError('properties must be an object')
                report['actions'].append({'asset': asset, 'class': row.get('class'),
                    'displayType': props.get('display_type'),
                    'enhancedInputAction': props.get('enhanced_input_action'),
                    'visibility': props.get('visibility'), 'opacity': props.get('render_opacity'),
                    'unavailableProbes': {k: v for k, v in props.items()
                                          if isinstance(v, str) and v.startswith('ERROR ')}})
                recognized = True
    if 'complete' in document and any(k in document for k in ('numErrors', 'startedUtc', 'diagnostics')):
        report['nativeCompilation'] = {key: document.get(key) for key in (
            'complete', 'ok', 'numErrors', 'numWarnings', 'startedUtc', 'finishedUtc', 'toolError')}
        if document.get('complete') is not True:
            add_issue(report, 'warning', 'native_build_incomplete', source,
                      'Retained build is incomplete; timeout does not imply cancellation.')
        if document.get('numErrors', 0) or document.get('toolError') or document.get('ok') is False:
            add_issue(report, 'error', 'native_build_error', source,
                      'Native build receipt reports errors or unsuccessful completion.')
        recognized = True
    if isinstance(document.get('error'), str):
        report['recipeError'] = document['error']
        add_issue(report, 'error', 'recipe_error', source,
                  'Recipe error is present; inspect partial changes and retained operation before replay.')
        recognized = True
    if not recognized:
        raise ValueError('Unsupported receipt shape; expected bindings, pin/action rows, build or error')
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('receipts', nargs='+', type=Path)
    args = parser.parse_args()
    output = {'schemaVersion': 1, 'readOnly': True, 'reports': [], 'inputErrors': []}
    for path in args.receipts:
        try:
            document = json.loads(path.read_text(encoding='utf-8-sig'))
            output['reports'].append(audit(document, str(path)))
        except (OSError, ValueError, TypeError, KeyError) as failure:
            output['inputErrors'].append({'source': str(path), 'error': str(failure)})
    print(json.dumps(output, indent=2, ensure_ascii=True))
    if output['inputErrors']:
        return 2
    return 1 if any(issue['severity'] == 'error' for report in output['reports']
                    for issue in report['issues']) else 0


if __name__ == '__main__':
    raise SystemExit(main())
