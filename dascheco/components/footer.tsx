
'use client'

import { motion } from 'framer-motion'
import { useInView } from 'react-intersection-observer'
import { Bot, ArrowUp, ExternalLink } from 'lucide-react'

export default function Footer() {
  const [ref, inView] = useInView({
    triggerOnce: true,
    threshold: 0.1
  })

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleExploreDefi = () => {
    if (typeof window !== 'undefined' && window.navigator?.share) {
      window.navigator.share({
        title: 'Defidash - Advanced DeFi Solutions',
        text: 'Experience revolutionary DeFi trading with AI agents',
        url: window.location.href
      })
    }
  }

  return (
    <footer className="bg-black border-t border-white/10">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Main Footer Content */}


        {/* Bottom Section */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={inView ? { opacity: 1 } : {}}
          transition={{ duration: 0.8, delay: 0.3 }}
          className="border-t border-white/10 py-8"
        >
          <div className="flex flex-col sm:flex-row justify-between items-center space-y-4 sm:space-y-0">
            <div className="text-gray-400 text-sm">
              © 2024 Defidash. Revolutionizing DeFi with advanced AI solutions.
            </div>
            
            <div className="flex items-center space-x-6">
              <div className="text-sm text-gray-400">
                Built on <span className="text-cyan-400 font-medium">Base Chain</span>
              </div>
              
              <button
                onClick={scrollToTop}
                className="bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-400 p-2 rounded-full transition-all duration-300 hover:scale-110"
                aria-label="Scroll to top"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </div>
        </motion.div>

        {/* Decorative Elements */}
        <div className="absolute bottom-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-cyan-500 to-transparent opacity-50"></div>
      </div>
    </footer>
  )
}
