// DASH Token Balance Checker using Ankr API
const DASH_TOKEN = '0x4d239554f4d1F80a6386a5E1E52Da08AAe34fff8'
const BASE_CHAIN_ID = '0x2105' // Base chain ID in hex (8453)

export interface TokenBalance {
  balance: string
  balanceRawInteger: string
  balanceUsd: string
  tokenDecimals: number
  tokenName: string
  tokenSymbol: string
}

export async function getDashTokenBalance(walletAddress: string): Promise<number> {
  const apiKey = process.env.ANKR_API_KEY
  
  if (!apiKey) {
    console.error('ANKR_API_KEY not configured')
    return 0
  }

  try {
    const response = await fetch(`https://rpc.ankr.com/multichain/${apiKey}/?ankr_getAccountBalance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'ankr_getAccountBalance',
        params: {
          blockchain: ['base'],
          walletAddress: walletAddress,
          onlyWhitelisted: false,
        },
        id: 1,
      }),
    })

    const data = await response.json()
    
    if (data.error) {
      console.error('Ankr API error:', data.error)
      return 0
    }

    // Find the DASH token in the assets
    const assets = data.result?.assets || []
    const dashToken = assets.find(
      (asset: any) => asset.contractAddress?.toLowerCase() === DASH_TOKEN.toLowerCase()
    )

    if (dashToken) {
      // Return balance as a number (considering decimals)
      const balance = parseFloat(dashToken.balance || '0')
      return balance
    }

    return 0
  } catch (error) {
    console.error('Error fetching token balance:', error)
    return 0
  }
}

export function calculateVotingPower(tokenBalance: number): number {
  // Voting power equals the number of tokens held
  // Minimum 1 token required to vote
  return tokenBalance
}

export function hasMinimumTokens(tokenBalance: number, minimum: number = 1): boolean {
  return tokenBalance >= minimum
}
