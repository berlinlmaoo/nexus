import Foundation

// The two APIError shapes the audit screen tells apart, as APIClient.swift throws them.
enum APIError: Error {
    case http(Int, String?)
    case unauthorized
    case decoding
    case transport(String)
    case offline
    case upgradeRequired(String)
}
