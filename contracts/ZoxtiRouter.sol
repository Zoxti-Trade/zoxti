// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function approve(address spender, uint256 value) external returns (bool);
}

interface IWETH9 is IERC20 {
    function deposit() external payable;
    function withdraw(uint256 wad) external;
}

interface IUniswapV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}

/**
 * @title ZoxtiOrderReceiver
 * @notice Minimal CREATE2 receiver deployed transiently inside `ZoxtiRouter.settleOrder`
 *         or `ZoxtiRouter.refundOrder` to sweep bridged ETH into the router.
 */
contract ZoxtiOrderReceiver {
    constructor(address payable router) payable {
        uint256 bal = address(this).balance;
        if (bal > 0) {
            (bool ok, ) = router.call{value: bal}("");
            require(ok, "SWEEP_FAIL");
        }
    }
}

/**
 * @title ZoxtiRouter
 * @notice One-step non-custodial stock-token cashier & partner router on Robinhood Chain (4663).
 *
 * Core flows:
 *  1. `predictOrderAddress(buyer, stock, minOut, referrer, salt)` -> deterministic CREATE2 deposit
 *     address for cross-chain bridges (Relay BTC / Base / Arbitrum / Solana -> Robinhood Chain ETH).
 *  2. `settleOrder(...)` -> permissionlessly sweeps the arrived ETH, leaves a small gas stipend for
 *     the buyer if their wallet has 0 ETH, splits the 0.50% fee (0% if buyer holds `discountMinBalance`
 *     of `projectToken`) between `referrer` and `feeCollector`, and swaps WETH -> Stock (1-hop or 2-hop
 *     via USDG) directly to `buyer`.
 *  3. `refundOrder(...)` -> if a bridged order cannot meet `minOut` or the buyer cancels, sends 100%
 *     of the arrived ETH straight to `buyer` with zero fee.
 *  4. `buyStock(...)` -> direct 1-click ETH -> Stock swap with onchain partner fee split.
 *  5. `sellStockForEth(...)` / `sellStockForUsdg(...)` -> 1-click Stock -> ETH or USDG exit.
 */
contract ZoxtiRouter {
    address public constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address public constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    uint160 internal constant MIN_SQRT_RATIO_PLUS_ONE = 4295128740;
    uint160 internal constant MAX_SQRT_RATIO_MINUS_ONE = 1461446703485210103287273052203988822378723970341;
    uint256 public constant BPS = 10_000;

    address public owner;
    address public feeCollector;
    address public projectToken;
    uint256 public discountMinBalance;
    uint256 public partnerBoostMinBalance;

    uint16 public feeBps = 50;             // 0.50% base fee (0% for token holders)
    uint16 public partnerShareBps = 5000;  // 50% of fee to referrer
    uint16 public boostedShareBps = 7000;  // 70% of fee to referrer if holding projectToken
    uint256 public gasStipendWei = 0.0004 ether;

    uint256 public totalOrdersSettled;
    uint256 public totalEthRouted;
    uint256 public totalPartnerEthPaid;
    uint256 public totalProtocolEthFees;

    mapping(address => uint256) public partnerEarnedWei;
    mapping(address => uint256) public partnerVolumeWei;

    address private _activePool;

    event StockBought(
        address indexed buyer,
        address indexed stock,
        address indexed referrer,
        uint256 ethIn,
        uint256 stockOut,
        uint256 feeWei,
        uint256 partnerWei,
        bytes32 orderSalt
    );

    event StockSold(
        address indexed seller,
        address indexed stock,
        address indexed tokenOut,
        uint256 stockIn,
        uint256 amountOut,
        uint256 feeWei
    );

    event OrderRefunded(address indexed buyer, address indexed orderAddress, uint256 ethRefunded, bytes32 salt);
    event ConfigUpdated(address projectToken, uint256 discountMinBalance, uint16 feeBps, address feeCollector);

    error NotOwner();
    error InvalidPoolCallback();
    error SlippageExceeded();
    error EmptyOrder();
    error TransferFailed();

    constructor(address _feeCollector) {
        owner = msg.sender;
        feeCollector = _feeCollector == address(0) ? msg.sender : _feeCollector;
    }

    receive() external payable {}

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function setConfig(
        address _projectToken,
        uint256 _discountMinBalance,
        uint256 _partnerBoostMinBalance,
        uint16 _feeBps,
        address _feeCollector,
        uint256 _gasStipendWei
    ) external onlyOwner {
        require(_feeBps <= 200, "FEE_TOO_HIGH");
        require(_feeCollector != address(0), "ZERO_COLLECTOR");
        projectToken = _projectToken;
        discountMinBalance = _discountMinBalance;
        partnerBoostMinBalance = _partnerBoostMinBalance;
        feeBps = _feeBps;
        feeCollector = _feeCollector;
        gasStipendWei = _gasStipendWei;
        emit ConfigUpdated(_projectToken, _discountMinBalance, _feeBps, _feeCollector);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "ZERO_OWNER");
        owner = newOwner;
    }

    function hasFeeDiscount(address user) public view returns (bool) {
        if (projectToken == address(0) || discountMinBalance == 0) return false;
        return IERC20(projectToken).balanceOf(user) >= discountMinBalance;
    }

    function computeOrderSalt(
        address buyer,
        address stock,
        uint256 minOut,
        address referrer,
        bytes32 userSalt
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(buyer, stock, minOut, referrer, userSalt));
    }

    function orderCreationCode() public view returns (bytes memory) {
        return abi.encodePacked(type(ZoxtiOrderReceiver).creationCode, abi.encode(address(this)));
    }

    function predictOrderAddress(
        address buyer,
        address stock,
        uint256 minOut,
        address referrer,
        bytes32 userSalt
    ) public view returns (address predicted, bytes32 fullSalt) {
        fullSalt = computeOrderSalt(buyer, stock, minOut, referrer, userSalt);
        bytes32 codeHash = keccak256(orderCreationCode());
        predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), fullSalt, codeHash)))));
    }

    /**
     * @notice Direct 1-click buy with ETH from the connected wallet.
     */
    function buyStock(
        address stock,
        address pool1,
        address pool2,
        uint256 minOut,
        address referrer,
        address recipient
    ) external payable returns (uint256 stockOut) {
        address to = recipient == address(0) ? msg.sender : recipient;
        stockOut = _executeBuy(to, stock, pool1, pool2, msg.value, minOut, referrer, bytes32(0), false);
    }

    /**
     * @notice Permissionlessly settles a bridged order sitting at its deterministic CREATE2 address.
     *         Parameters (`buyer`, `stock`, `minOut`, `referrer`, `userSalt`) are cryptographically
     *         committed into the CREATE2 address, so no caller can alter the recipient or slippage floor.
     */
    function settleOrder(
        address buyer,
        address stock,
        uint256 minOut,
        address referrer,
        bytes32 userSalt,
        address pool1,
        address pool2
    ) external returns (uint256 stockOut) {
        (address orderAddr, bytes32 fullSalt) = predictOrderAddress(buyer, stock, minOut, referrer, userSalt);
        uint256 balBefore = address(this).balance;
        uint256 orderBal = orderAddr.balance;
        if (orderBal == 0) revert EmptyOrder();

        new ZoxtiOrderReceiver{salt: fullSalt}(payable(address(this)));
        uint256 swept = address(this).balance - balBefore;
        if (swept == 0) revert EmptyOrder();

        stockOut = _executeBuy(buyer, stock, pool1, pool2, swept, minOut, referrer, userSalt, true);
    }

    /**
     * @notice Refunds 100% of a bridged order's ETH directly to `buyer` if the swap cannot meet `minOut`
     *         or if `buyer` / `owner` chooses to cancel.
     */
    function refundOrder(
        address buyer,
        address stock,
        uint256 minOut,
        address referrer,
        bytes32 userSalt
    ) external returns (uint256 refundedWei) {
        (address orderAddr, bytes32 fullSalt) = predictOrderAddress(buyer, stock, minOut, referrer, userSalt);
        uint256 balBefore = address(this).balance;
        if (orderAddr.balance == 0) revert EmptyOrder();

        new ZoxtiOrderReceiver{salt: fullSalt}(payable(address(this)));
        refundedWei = address(this).balance - balBefore;
        _sendEth(buyer, refundedWei);
        emit OrderRefunded(buyer, orderAddr, refundedWei, userSalt);
    }

    /**
     * @notice 1-click sell: swaps `stockIn` of `stock` into native ETH (1-hop or 2-hop via USDG).
     */
    function sellStockForEth(
        address stock,
        uint256 stockIn,
        address pool1,
        address pool2,
        uint256 minEthOut,
        address referrer,
        address recipient
    ) external returns (uint256 ethOut) {
        address to = recipient == address(0) ? msg.sender : recipient;
        if (!IERC20(stock).transferFrom(msg.sender, address(this), stockIn)) revert TransferFailed();

        uint256 wethOut;
        if (pool2 == address(0)) {
            wethOut = _swapExactIn(pool1, stock, WETH, stockIn, address(this));
        } else {
            uint256 midUsdg = _swapExactIn(pool1, stock, USDG, stockIn, address(this));
            wethOut = _swapExactIn(pool2, USDG, WETH, midUsdg, address(this));
        }

        IWETH9(WETH).withdraw(wethOut);
        (uint256 feeWei, ) = _takeFee(msg.sender, referrer, wethOut);
        ethOut = wethOut - feeWei;
        if (ethOut < minEthOut) revert SlippageExceeded();

        _sendEth(to, ethOut);
        emit StockSold(msg.sender, stock, address(0), stockIn, ethOut, feeWei);
    }

    /**
     * @notice 1-click sell: swaps `stockIn` of `stock` into USDG stablecoin.
     */
    function sellStockForUsdg(
        address stock,
        uint256 stockIn,
        address pool1,
        address pool2,
        uint256 minUsdgOut,
        address recipient
    ) external returns (uint256 usdgOut) {
        address to = recipient == address(0) ? msg.sender : recipient;
        if (!IERC20(stock).transferFrom(msg.sender, address(this), stockIn)) revert TransferFailed();

        if (pool2 == address(0)) {
            usdgOut = _swapExactIn(pool1, stock, USDG, stockIn, to);
        } else {
            uint256 midWeth = _swapExactIn(pool1, stock, WETH, stockIn, address(this));
            usdgOut = _swapExactIn(pool2, WETH, USDG, midWeth, to);
        }
        if (usdgOut < minUsdgOut) revert SlippageExceeded();
        emit StockSold(msg.sender, stock, USDG, stockIn, usdgOut, 0);
    }

    function _executeBuy(
        address buyer,
        address stock,
        address pool1,
        address pool2,
        uint256 grossWei,
        uint256 minOut,
        address referrer,
        bytes32 orderSalt,
        bool withGasStipend
    ) internal returns (uint256 stockOut) {
        if (grossWei == 0) revert EmptyOrder();

        uint256 remaining = grossWei;
        if (withGasStipend && buyer.balance < gasStipendWei && remaining > gasStipendWei * 10) {
            uint256 topUp = gasStipendWei - buyer.balance;
            remaining -= topUp;
            _sendEth(buyer, topUp);
        }

        (uint256 feeWei, uint256 partnerWei) = _takeFee(buyer, referrer, remaining);
        uint256 swapWei = remaining - feeWei;

        IWETH9(WETH).deposit{value: swapWei}();

        if (pool2 == address(0)) {
            stockOut = _swapExactIn(pool1, WETH, stock, swapWei, buyer);
        } else {
            uint256 midUsdg = _swapExactIn(pool1, WETH, USDG, swapWei, address(this));
            stockOut = _swapExactIn(pool2, USDG, stock, midUsdg, buyer);
        }

        if (stockOut < minOut) revert SlippageExceeded();

        totalOrdersSettled += 1;
        totalEthRouted += grossWei;

        emit StockBought(buyer, stock, referrer, grossWei, stockOut, feeWei, partnerWei, orderSalt);
    }

    function _takeFee(
        address user,
        address referrer,
        uint256 amountWei
    ) internal returns (uint256 feeWei, uint256 partnerWei) {
        if (feeBps == 0 || hasFeeDiscount(user)) {
            return (0, 0);
        }
        feeWei = (amountWei * feeBps) / BPS;
        if (feeWei == 0) return (0, 0);

        if (referrer != address(0) && referrer != user) {
            uint16 share = partnerShareBps;
            if (
                projectToken != address(0) &&
                partnerBoostMinBalance > 0 &&
                IERC20(projectToken).balanceOf(referrer) >= partnerBoostMinBalance
            ) {
                share = boostedShareBps;
            }
            partnerWei = (feeWei * share) / BPS;
            if (partnerWei > 0) {
                partnerEarnedWei[referrer] += partnerWei;
                partnerVolumeWei[referrer] += amountWei;
                totalPartnerEthPaid += partnerWei;
                _sendEth(referrer, partnerWei);
            }
        }

        uint256 protocolWei = feeWei - partnerWei;
        if (protocolWei > 0) {
            totalProtocolEthFees += protocolWei;
            _sendEth(feeCollector, protocolWei);
        }
    }

    function _swapExactIn(
        address pool,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        address recipient
    ) internal returns (uint256 amountOut) {
        address token0 = IUniswapV3Pool(pool).token0();
        bool zeroForOne = tokenIn == token0;
        require(zeroForOne || tokenIn == IUniswapV3Pool(pool).token1(), "BAD_POOL_IN");

        _activePool = pool;
        (int256 amount0, int256 amount1) = IUniswapV3Pool(pool).swap(
            recipient,
            zeroForOne,
            int256(amountIn),
            zeroForOne ? MIN_SQRT_RATIO_PLUS_ONE : MAX_SQRT_RATIO_MINUS_ONE,
            abi.encode(tokenIn)
        );
        _activePool = address(0);

        amountOut = uint256(-(zeroForOne ? amount1 : amount0));
        require(tokenOut != address(0) && amountOut > 0, "ZERO_OUT");
    }

    function uniswapV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data
    ) external {
        if (msg.sender != _activePool) revert InvalidPoolCallback();
        address tokenIn = abi.decode(data, (address));
        uint256 toPay = amount0Delta > 0 ? uint256(amount0Delta) : uint256(amount1Delta);
        if (!IERC20(tokenIn).transfer(msg.sender, toPay)) revert TransferFailed();
    }

    function _sendEth(address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok, ) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
