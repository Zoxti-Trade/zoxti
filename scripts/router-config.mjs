// Links ZXTI to ZoxtiRouter: node zoxti/scripts/router-config.mjs --token 0x.. --discount 1000000 --boost 5000000 [--send]
// Without --send it only simulates. The owner key is read from the GUI prompt, never from args or files.
import path from "node:path";
import { spawn } from "node:child_process";
import { createPublicClient, createWalletClient, http, defineChain, parseAbi, parseUnits, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const ROUTER = "0xaaada4d235383d1a14ffa0fa47d81cdd1747b7c9";
const ROOT = path.resolve(import.meta.dirname, "..", "..");
const chain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
});
const abi = parseAbi([
  "function owner() view returns (address)",
  "function projectToken() view returns (address)",
  "function discountMinBalance() view returns (uint256)",
  "function partnerBoostMinBalance() view returns (uint256)",
  "function feeBps() view returns (uint16)",
  "function feeCollector() view returns (address)",
  "function gasStipendWei() view returns (uint256)",
  "function hasFeeDiscount(address) view returns (bool)",
  "function setConfig(address,uint256,uint256,uint16,address,uint256)",
]);

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const token = arg("token");
if (!/^0x[0-9a-fA-F]{40}$/.test(token || "")) throw new Error("--token 0x... required");
const discount = parseUnits(arg("discount") || "1000000", 18);
const boost = parseUnits(arg("boost") || "5000000", 18);

const client = createPublicClient({ chain, transport: http() });
const read = (functionName, args) => client.readContract({ address: ROUTER, abi, functionName, args });
const [owner, feeBps, feeCollector, gasStipendWei, curToken] = await Promise.all(
  ["owner", "feeBps", "feeCollector", "gasStipendWei", "projectToken"].map((f) => read(f)),
);
console.log(`router ${ROUTER}\nowner ${owner}\ncurrent token ${curToken}, fee ${feeBps} bps, collector ${feeCollector}`);

const args = [token, discount, boost, feeBps, feeCollector, gasStipendWei];
await client.simulateContract({ address: ROUTER, abi, functionName: "setConfig", args, account: owner });
console.log(`[OK] simulated setConfig(token=${token}, discount=${arg("discount") || "1000000"}, boost=${arg("boost") || "5000000"}) from owner`);
if (!process.argv.includes("--send")) process.exit(0);

const key = await new Promise((resolve, reject) => {
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-Sta", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "pons-preflight", "key-prompt.ps1"),
      "-ProjectTitle", "ZoxtiRouter setConfig", "-SummaryLine", `Owner ${owner.slice(0, 6)}…${owner.slice(-4)} links $ZXTI`],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const chunks = [];
  child.stdout.on("data", (d) => chunks.push(d));
  child.on("close", (code) => (code === 0 && chunks.length ? resolve(Buffer.concat(chunks).toString("utf8").trim()) : reject(new Error("Cancelled in signer dialog."))));
});
const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
if (account.address.toLowerCase() !== owner.toLowerCase()) throw new Error(`Key is for ${account.address}, not the router owner.`);
console.log(`owner balance ${formatEther(await client.getBalance({ address: owner }))} ETH`);

const wallet = createWalletClient({ account, chain, transport: http() });
const hash = await wallet.writeContract({ address: ROUTER, abi, functionName: "setConfig", args });
const receipt = await client.waitForTransactionReceipt({ hash });
if (receipt.status !== "success") throw new Error(`setConfig reverted: ${hash}`);
console.log(`[OK] setConfig confirmed https://robinhoodchain.blockscout.com/tx/${hash}`);
console.log(`projectToken ${await read("projectToken")}, discount ${formatEther(await read("discountMinBalance"))}, boost ${formatEther(await read("partnerBoostMinBalance"))}`);
