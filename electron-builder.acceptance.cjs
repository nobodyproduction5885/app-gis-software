const path = require('node:path');

const icon = path.join(__dirname, 'build', 'icons', 'icon.ico');

module.exports = {
  appId: 'com.nobodyworld.landterrainworkspace.acceptance',
  productName: 'Land Terrain Workspace Acceptance',
  extraMetadata: {
    name: 'land-terrain-workspace-acceptance',
  },
  files: ['dist/**/*', 'electron/**/*', 'build/icons/icon.png', 'package.json'],
  directories: {
    buildResources: path.join(__dirname, 'build', 'icons'),
    output: process.env.LAND_TERRAIN_ACCEPTANCE_OUTPUT || 'release-artifacts-acceptance',
  },
  publish: null,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon,
    artifactName: 'Land-Terrain-Workspace-Acceptance-${version}-windows-${arch}.${ext}',
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    selectPerMachineByDefault: false,
    allowToChangeInstallationDirectory: false,
    createStartMenuShortcut: true,
    createDesktopShortcut: false,
    runAfterFinish: false,
    deleteAppDataOnUninstall: false,
    installerIcon: icon,
    uninstallerIcon: icon,
    installerHeaderIcon: icon,
    shortcutName: 'Land Terrain Workspace Acceptance',
    uninstallDisplayName: 'Land Terrain Workspace Acceptance ${version}',
  },
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
};
