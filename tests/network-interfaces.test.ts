import assert from 'node:assert/strict'
import test from 'node:test'
import {
  analyzeNetworkInterfaces,
  isCgnatIpv4,
  isPrivateLanIpv4,
  isTailscaleIpv6
} from '../src/worker/network-interfaces.ts'

test('separates confirmed Tailscale IPv4 from unconfirmed 100.64/10 CGNAT/VPN and ignores loopback/link-local', () => {
  const snapshot = analyzeNetworkInterfaces(
    {
      lo0: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8'
        }
      ],
      en0: [
        {
          address: '192.168.1.28',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: 'aa:bb:cc:dd:ee:01',
          internal: false,
          cidr: '192.168.1.28/24'
        },
        {
          address: 'fe80::1%en0',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: 'aa:bb:cc:dd:ee:01',
          internal: false,
          cidr: 'fe80::1/64',
          scopeid: 4
        }
      ],
      utun4: [
        {
          address: '100.80.12.34',
          netmask: '255.255.255.255',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '100.80.12.34/32'
        },
        {
          address: 'fd7a:115c:a1e0::1234',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: 'fd7a:115c:a1e0::1234/128',
          scopeid: 0
        }
      ],
      utun5: [
        {
          address: '100.64.10.2',
          netmask: '255.192.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '100.64.10.2/10'
        }
      ]
    },
    { nowMs: 1_700_000_000_000, platform: 'darwin', tailscaleSelfIps: ['100.80.12.34'] }
  )

  assert.equal(snapshot.status, 'online')
  assert.equal(snapshot.activeInterfaceCount, 3)
  assert.deepEqual(
    snapshot.lanIpv4.map((a) => a.address),
    ['192.168.1.28']
  )
  assert.deepEqual(
    snapshot.tailscaleIpv4.map((a) => a.address),
    ['100.80.12.34']
  )
  assert.deepEqual(
    snapshot.cgnatIpv4.map((a) => a.address),
    ['100.64.10.2']
  )
  assert.deepEqual(
    snapshot.tailscaleIpv6.map((a) => a.address),
    ['fd7a:115c:a1e0::1234']
  )
})

test('reports tailscale-only when only Tailscale addresses are active, and offline when none', () => {
  const tsOnly = analyzeNetworkInterfaces({
    tailscale0: [
      {
        address: '100.100.1.5',
        netmask: '255.192.0.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: false,
        cidr: '100.100.1.5/10'
      }
    ]
  })
  assert.equal(tsOnly.status, 'tailscale-only')

  const offline = analyzeNetworkInterfaces({
    lo: [
      {
        address: '127.0.0.1',
        netmask: '255.0.0.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: true,
        cidr: '127.0.0.1/8'
      }
    ],
    en0: [
      {
        address: '169.254.10.2',
        netmask: '255.255.0.0',
        family: 'IPv4',
        mac: 'aa:bb:cc:dd:ee:02',
        internal: false,
        cidr: '169.254.10.2/16'
      }
    ]
  })
  assert.equal(offline.status, 'offline')
  assert.equal(offline.activeInterfaceCount, 0)
})

test('validates RFC 1918 and RFC 6598 CGNAT boundary checks', () => {
  assert.equal(isPrivateLanIpv4('10.0.0.1'), true)
  assert.equal(isPrivateLanIpv4('172.16.0.1'), true)
  assert.equal(isPrivateLanIpv4('172.32.0.1'), false)
  assert.equal(isPrivateLanIpv4('192.168.0.1'), true)

  assert.equal(isCgnatIpv4('100.64.0.1'), true)
  assert.equal(isCgnatIpv4('100.127.255.254'), true)
  assert.equal(isCgnatIpv4('100.63.255.255'), false)
  assert.equal(isCgnatIpv4('100.128.0.1'), false)

  assert.equal(isTailscaleIpv6('fd7a:115c:a1e0::ab12'), true)
  assert.equal(isTailscaleIpv6('fd00::1'), false)
})
