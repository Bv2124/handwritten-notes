// A typed-out exam answer script that exercises every block type in parse.ts.
export const EXAM_TEXT = `::center PART - A
::center (Answer all questions)

1. Confidentiality means only the authorised sender and receiver can read the message. It is achieved using encryption.

2. A nonce is a number used only once. It prevents replay attacks because an old message carries an old nonce.

3. Symmetric key uses the same key for encryption and decryption, while asymmetric key uses a public key and a private key pair.

4. A message digest is a fixed length hash value of a message. Example: SHA-256 gives a 256 bit digest.

---page
::center PART - B

5.
## Explain the working of a stream cipher with a neat example
	A stream cipher encrypts the plain text one bit (or byte) at a time by combining it with a key stream generated from a secret key.

## Steps
1. The sender and receiver share a secret key K.
2. A key stream generator produces bits $k_1, k_2, k_3$ from K.
3. Each plain text bit is XORed with the key stream bit.
4. The receiver generates the same key stream and XORs again to get back the plain text.

$C_i = P_i (+) k_i$
$P_i = C_i (+) k_i$

## Properties
a) It is very fast and suited for real time data like voice.
b) Errors do not propagate to the next bits.
c) The same key stream must never be reused, otherwise $C_1 (+) C_2 = P_1 (+) P_2$ is exposed.
d) Example: RC4 and A5/1 used in GSM mobile phones.

=> Hence stream ciphers give **high speed** encryption with very little hardware.

6.
## Compare symmetric and asymmetric key cryptography
>> Both methods are used together in practice: asymmetric keys exchange a session key, and the session key encrypts the bulk data.

| Feature | Symmetric | Asymmetric |
|---|---|---|
| Keys used | One shared key | Public and private key |
| Speed | Very fast | Slow |
| Key size | 128 or 256 bits | 2048 bits or more |
| Example | AES, DES | RSA, ECC |

## Advantages of asymmetric keys
* No need to share a secret key in advance.
* Supports digital signatures.
* Key distribution is easy for $n$ users: only $2n$ keys instead of $n^2$.

=> Conclusion: symmetric is used for speed, asymmetric for key exchange.`;
