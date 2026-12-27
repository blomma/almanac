#
# This file is the default set of rules to build a Pebble plugin: a pbw holding only the plugin's
# script (and its config page, if it has one), with nothing to install on the watch.
#
# One rule is our own: a plugin is a single script, so the files that "pluginFiles" in package.json
# lists are joined into the one that "script" names there.
#
import json

top = '.'
out = 'build'


def join_plugin(ctx):
    with open(ctx.path.find_node('package.json').abspath()) as f:
        package = json.load(f)
    sources = [ctx.path.find_node(path).read(encoding='utf-8') for path in package['pluginFiles']]
    script = ctx.path.make_node(package['pebble']['plugin']['script'])
    script.parent.mkdir()
    script.write('\n'.join(sources), encoding='utf-8')


def options(ctx):
    ctx.load('pebble_sdk')


def configure(ctx):
    join_plugin(ctx)  # first, as the SDK checks here that the script exists
    ctx.load('pebble_sdk')


def build(ctx):
    join_plugin(ctx)
    ctx.load('pebble_sdk')
    ctx.pbl_bundle(binaries=[])
