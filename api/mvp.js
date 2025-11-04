const { Client } = require('tplink-smarthome-api')

/**
 * Game 1 - 192.168.1.108
 * Game 2 - 192.168.1.109
 * Game 3 - 192.168.1.111
 * Game 4 - 192.168.1.110
 */
const client = new Client()
console.log(client.devices)
client.getDevice({ host: '192.168.1.108' })
  .then(async (device) => {
    //   device.getSysInfo().then(console.log);
    // device.setPowerState(true);
    console.log(await device.lighting.getLightState())
    await device.lighting.setLightState({
      on_off: 1,
      hue: 300,
      saturation: 100
    })
    console.log(await device.lighting.getLightState())
    return device
  })

// // Look for devices, log to console, and turn them on
// client.startDiscovery().on('device-new', (device) => {
//   device.getSysInfo().then(console.log);
//   device.setPowerState(true);
// });
